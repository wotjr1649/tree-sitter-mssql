import {
  aliased_with_columns,
  comma_list,
  optional_parenthesis,
  paren_list,
  paren_pair,
  wrapped_in_parenthesis,
} from '../helpers.js';

// ORDER BY/OFFSET FETCH/OPTION/FOR — the clauses that trail an *outermost*
// query only: a lone `_select_statement`, or a whole `set_operation`. They
// never trail an individual `query_specification` branch of a union — that
// is the ARCH-4 defect this file's `set_operation`/`query_specification`
// split exists to close, so don't attach a future trailing clause to
// `query_specification` on the strength of this comment. A shared nonempty
// suffix avoids expanding every optional combination in each caller.
function trailing_sort_and_hint_clauses($) {
  return optional($._trailing_sort_and_hint_clauses);
}

// FROM/WHERE/GROUP BY/HAVING/WINDOW — shared by every query body.
// SQL Server accepts WHERE, GROUP BY and HAVING independently of FROM.
function query_specification_rest($) {
  return optional($._query_specification_rest);
}

// SELECT [INTO] plus that rest. PARSEONLY accepts INTO on every set branch;
// the constraint layer checks nested-query, INSERT-source and view scope.
function query_specification_body($) {
  return seq(
    $.select,
    optional(seq($.keyword_into, $.object_reference, optional($.on_filegroup))),
    query_specification_rest($),
  );
}

export default {
  _query_specification_rest: ($) =>
    choice(
      seq(
        $.from,
        optional($.where),
        optional($.group_by),
        optional($.having),
        optional($.window_clause),
      ),
      seq($.where, optional($.group_by), optional($.having), optional($.window_clause)),
      seq($.group_by, optional($.having), optional($.window_clause)),
      seq($.having, optional($.window_clause)),
      $.window_clause,
    ),
  _trailing_sort_and_hint_clauses: ($) =>
    choice(
      seq($.order_by, optional($.offset_fetch), optional($.option_clause), optional($.for_clause)),
      seq($.offset_fetch, optional($.option_clause), optional($.for_clause)),
      seq($.option_clause, optional($.for_clause)),
      $.for_clause,
    ),

  // WITH [XMLNAMESPACES (...) ,] cte [, ...] — the namespace declaration
  // goes first, where a CTE list starts, and may be followed by CTEs.
  _cte: ($) =>
    seq(
      $.keyword_with,
      choice(seq($.xmlnamespaces, repeat(seq(',', $.cte))), comma_list($.cte, true)),
    ),

  // XMLNAMESPACES ('uri' AS prefix [, ...] [, DEFAULT 'uri']) — declares
  // the prefixes the query's XQuery methods use.
  xmlnamespaces: ($) => seq($.keyword_xmlnamespaces, paren_list($.xmlnamespace, true)),

  xmlnamespace: ($) =>
    choice(
      seq(field('uri', $.literal), $.keyword_as, field('prefix', $.identifier)),
      seq($.keyword_default, field('uri', $.literal)),
    ),

  cte: ($) =>
    seq(
      field('name', $.identifier),
      optional(paren_list(field('argument', $.identifier))),
      $.keyword_as,
      // A CTE body is a query, not another `_dml_read`: that rule's leading
      // CTE would accept `WITH a AS (WITH b AS (...) SELECT ...)`, which
      // T-SQL rejects.
      wrapped_in_parenthesis(alias($._query_expression, $.statement)),
    ),

  // A union's own ORDER BY/OFFSET FETCH/OPTION sort and hint the combined
  // result, not the last branch — attaching them only here (never on an
  // individual `query_specification` branch) is what makes
  // `SELECT a FROM t UNION SELECT b FROM u ORDER BY 1` describe a query with
  // one sort over the whole union instead of a sort scoped to branch two.
  // SQL Server rejects an unparenthesized non-final branch carrying its own
  // trailing clause outright (`SELECT a FROM t ORDER BY 1 UNION SELECT b
  // FROM u` errors, pinned in errors.txt), so `query_specification` — not
  // the trailing-clause-bearing `_select_statement` — is what every branch
  // composes from. A *parenthesized* branch's own trailing clause
  // (`(SELECT TOP 1 a FROM t ORDER BY a) UNION ALL (SELECT TOP 1 b FROM u
  // ORDER BY b)`, valid when TOP or OFFSET/FETCH is present) is not modeled
  // either way — it already failed to parse before this rule existed, and
  // this change does not resolve or worsen that gap; see
  // test/fixtures/README.md's "Not parsed on purpose" section.
  // Every branch may carry INTO (LocalDB 17.0.1000.7, levels 100-170).
  // Parentheses stay on the branch, outside its query_specification core.
  set_operation: ($) =>
    prec.right(
      seq(
        $.query_specification,
        repeat1(
          seq(
            field(
              'operation',
              choice(
                seq($.keyword_union, optional($.keyword_all)),
                $.keyword_except,
                $.keyword_intersect,
              ),
            ),
            $.query_specification,
          ),
        ),
        trailing_sort_and_hint_clauses($),
      ),
    ),

  // The body without its own parenthesis wrapper. `_select_statement`
  // aliases this so a lone SELECT still has one `query_specification`
  // node, while the parentheses around `(SELECT 1 ORDER BY 1)` stay
  // outside that node and around the trailing clauses too.
  _query_specification_core: ($) => query_specification_body($),

  // One branch of a set_operation. A named rule, not an inline helper, so
  // the branch is one node rather than a flat list of its children.
  query_specification: ($) =>
    choice(
      optional_parenthesis($._query_specification_core),
      wrapped_in_parenthesis($.set_operation),
    ),

  // SELECT ... [INTO new_table] [FROM ...] [WHERE ...] [GROUP BY ...]
  // [HAVING ...] [WINDOW ...] [ORDER BY ...] [OFFSET ... FETCH ...]
  // [OPTION (...)] [FOR XML ... | FOR JSON ... | FOR UPDATE]
  //
  // The trailing clauses sit here, and on `set_operation`, rather than on
  // `query_specification`: they scope to the outermost query, never to one
  // branch of a union.
  _select_statement: ($) =>
    choice(
      seq(
        alias($._query_specification_core, $.query_specification),
        trailing_sort_and_hint_clauses($),
      ),
      wrapped_in_parenthesis(
        seq(
          alias($._query_specification_core, $.query_specification),
          trailing_sort_and_hint_clauses($),
        ),
      ),
    ),

  select: ($) =>
    seq(
      $.keyword_select,
      choice(
        seq(optional($.keyword_distinct), optional($.top_clause), $.select_expression),
        seq($.keyword_all, $.top_clause, $.select_expression),
      ),
    ),

  // T-SQL TOP: `TOP (expression)` or the legacy bare `TOP n`, optionally
  // `PERCENT` and `WITH TIES`. The bare form takes only a natural number,
  // which is all SQL Server accepts there.
  top_clause: ($) =>
    seq(
      $.keyword_top,
      choice(wrapped_in_parenthesis($._expression), alias($._natural_number, $.literal)),
      optional($.keyword_percent),
      optional(seq($.keyword_with, $.keyword_ties)),
    ),

  select_expression: ($) =>
    comma_list(choice($.term, alias($._select_assignment, $.assignment)), true),

  _select_assignment: ($) =>
    seq(
      field('left', alias($._variable_field, $.field)),
      choice('+=', '-=', '*=', '/=', '%=', '&=', '^=', '|=', '||='),
      field('right', $._expression),
    ),

  _variable_field: ($) => field('name', alias($._tsql_parameter, $.identifier)),

  term: ($) => seq(field('value', choice($.all_fields, $._expression)), optional($._column_alias)),

  all_fields: ($) => seq(optional(seq($.object_reference, '.')), '*'),

  // FOR XML { RAW | AUTO | EXPLICIT | PATH [('name')] } [, option ...]
  // FOR JSON { AUTO | PATH } [, option ...]
  // FOR UPDATE [OF column [, ...]] and FOR READ ONLY (cursor declarations)
  // The XML/JSON options (ELEMENTS, ROOT('r'), TYPE, BINARY BASE64, ...)
  // are identifiers.
  for_clause: ($) =>
    prec.right(
      seq(
        $.keyword_for,
        choice(
          seq($.keyword_xml, comma_list($.for_option, true)),
          seq($.keyword_json, comma_list($.for_option, true)),
          $.keyword_browse,
          seq($.keyword_update, optional(seq($.keyword_of, comma_list($.identifier, true)))),
          seq($.keyword_read, $.keyword_only),
        ),
      ),
    ),

  for_option: ($) =>
    prec.right(
      seq(
        $.identifier,
        optional(wrapped_in_parenthesis(optional($.literal))),
        repeat($.identifier),
      ),
    ),

  partition_by: ($) => seq($.keyword_partition, $.keyword_by, comma_list($._expression, true)),

  frame_definition: ($) =>
    seq(
      choice(
        seq($.keyword_unbounded, $.keyword_preceding),
        seq(field('start', alias($._integer, $.literal)), $.keyword_preceding),
        $._current_row,
        seq(field('end', alias($._integer, $.literal)), $.keyword_following),
        seq($.keyword_unbounded, $.keyword_following),
      ),
    ),

  window_frame: ($) =>
    seq(
      choice($.keyword_range, $.keyword_rows),
      choice(
        seq($.keyword_between, $.frame_definition, $.keyword_and, $.frame_definition),
        $.frame_definition,
      ),
    ),

  // The optional leading identifier is `existing_window_name` — a
  // previously-declared named window (see window_clause below) this
  // specification refines, e.g. `WINDOW w AS (w2 ORDER BY a)` or
  // `SUM(x) OVER (w2 ORDER BY a)`.
  window_specification: ($) => seq($._window_specification_prefix, optional($.window_frame), ')'),

  // Reduce the optional window prefix before expanding the frame.
  _window_specification_prefix: ($) =>
    seq(
      '(',
      optional(field('base_window', $.identifier)),
      optional($.partition_by),
      optional($.order_by),
    ),

  // OVER may reference a named window declared in the query's own WINDOW
  // clause (SQL Server 2022) instead of repeating a window_specification.
  window_function: ($) =>
    seq(
      choice($.invocation, $.next_value_for),
      optional(seq(choice($.keyword_ignore, $.keyword_respect), $.keyword_nulls)),
      $.keyword_over,
      choice($.window_specification, field('window', $.identifier)),
    ),

  // WINDOW w AS (spec) [, ...] — SQL Server 2022. Declares one or more
  // named windows an OVER clause elsewhere in the same query can reference
  // by name instead of repeating its specification.
  //
  // WINDOW becoming a keyword takes the AS-less alias slot right after a
  // relation reduces, the same collision class as `bulk`/`tablesample`:
  // `FROM t window` errors; `FROM t AS window` still
  // works, and `SELECT window FROM t` (the column slot) is unaffected.
  window_clause: ($) => seq($.keyword_window, comma_list($.named_window, true)),

  named_window: ($) => seq(field('name', $.identifier), $.keyword_as, $.window_specification),

  // A table alias — `relation`, `apply_join`, `pivot_clause`,
  // `unpivot_clause` and `merge` all reach this. SQL Server rejects a
  // string literal here (only a `term`'s column alias accepts one — see
  // `_column_alias` below).
  _alias: ($) => seq(optional($.keyword_as), field('alias', alias($._alias_name, $.identifier))),

  // A select-list column alias — the one alias position where a
  // single-quoted string literal is also accepted, e.g. SUM(x) 'TotalX' or
  // SUM(x) AS 'TotalX', alongside a plain identifier.
  _column_alias: ($) =>
    seq(
      optional($.keyword_as),
      field(
        'alias',
        choice(alias($._alias_name, $.identifier), alias($._single_quote_string, $.literal)),
      ),
    ),

  from: ($) =>
    seq(
      $.keyword_from,
      comma_list($._relation_with_hint, true),
      repeat(choice($.join, $.cross_join, $.apply_join, $.pivot_clause, $.unpivot_clause)),
    ),

  // OFFSET n { ROW | ROWS } [FETCH { FIRST | NEXT } n { ROW | ROWS } ONLY]
  // prec.right: a following FETCH belongs to this clause, not to a cursor
  // FETCH statement starting the next one.
  offset_fetch: ($) =>
    prec.right(
      seq(
        $.keyword_offset,
        $._expression,
        choice($.keyword_row, $.keyword_rows),
        optional(
          seq(
            $.keyword_fetch,
            choice($.keyword_first, $.keyword_next),
            $._expression,
            choice($.keyword_row, $.keyword_rows),
            $.keyword_only,
          ),
        ),
      ),
    ),

  // T-SQL query hint clause, e.g. OPTION (HASH GROUP, FAST 10, MAXDOP 1) or
  // OPTION (OPTIMIZE FOR (@x = 'literal', @y UNKNOWN)). Hints other than
  // OPTIMIZE FOR, RECOMPILE and TABLE HINT are identifiers — T-SQL has dozens, most of
  // them multi-word, and nothing downstream needs them distinguished.
  option_clause: ($) =>
    seq($.keyword_option, wrapped_in_parenthesis(comma_list($.query_hint, true))),

  query_hint: ($) =>
    prec.right(
      choice(
        seq(
          $.keyword_optimize,
          $.keyword_for,
          choice($.keyword_unknown, wrapped_in_parenthesis(comma_list($.optimize_for_item, true))),
        ),
        $.keyword_recompile,
        seq(
          $.keyword_table,
          alias($.keyword_hint, $.identifier),
          wrapped_in_parenthesis(
            seq($.identifier, optional(seq(',', comma_list($.table_hint_item, true)))),
          ),
        ),
        seq(
          alias($.keyword_use, $.identifier),
          $.identifier,
          choice($.literal, paren_list($.literal, true)),
        ),
        seq(
          $.identifier,
          repeat(choice($.identifier, alias($._natural_number, $.literal))),
          optional(seq('=', $.literal)),
          optional(paren_list($.literal, true)),
        ),
      ),
    ),

  optimize_for_item: ($) =>
    seq(field('name', $.identifier), choice(seq('=', $.literal), $.keyword_unknown)),

  // `relation`/`_relation_with_hint` are reused across every read-side row
  // source (`from`, `join`, `cross_join`) — INSERT/UPDATE/DELETE/MERGE's
  // write target is a narrower `write_target()` (helpers.js) that
  // deliberately does not reach `relation`, since SQL Server only accepts
  // `changetable`, `for_system_time_clause` and `tablesample_clause` as a
  // read-side row source, never as a write target. This grammar does still
  // accept a wider surface than SQL Server itself in several other places
  // (`option`, `query_hint`, the bare-identifier tail of
  // `_column_constraint`) on the reasoning that a linter consuming this
  // tree can reject what SQL Server would, and a narrower grammar can only
  // ever reject a valid query, never accept an invalid one silently in the
  // other direction — but the write target is not one of those places.
  relation: ($) =>
    seq(
      choice(
        $.subquery,
        $.invocation,
        // `FROM ::fn_trace_gettable(...)`: the pre-2005 call of a system table-valued function.
        // tree-check keeps the name to one undelimited part and rejects the clauses SQL Server
        // rejects after it.
        seq('::', $.invocation),
        $.object_reference,
        wrapped_in_parenthesis($.values),
        // DML OUTPUT row sources belong to INSERT; the constraint layer checks scope and OUTPUT.
        wrapped_in_parenthesis(choice($.merge, $.delete, $.update, $.insert)),
        $.opendatasource_reference,
        $.changetable,
        wrapped_in_parenthesis(seq($._relation_with_hint, repeat1(choice($.join, $.cross_join)))),
      ),
      // FOR SYSTEM_TIME sits between the table reference and its alias
      // (`FROM t FOR SYSTEM_TIME AS OF x AS t1`), per the documented
      // syntax — not after the alias, where table hints and TABLESAMPLE
      // go.
      optional($.for_system_time_clause),
      optional(seq($.keyword_for, $.keyword_path)),
      aliased_with_columns($),
      // The deprecated bare hint sits inside `relation` rather than beside
      // it in `_relation_with_hint`: after the table name the parser has
      // to shift `(` for both an invocation and the hint from the same
      // state, and reducing `relation` first would lose to the
      // invocation's shift on precedence.
      optional(alias($._bare_table_hint, $.table_hint)),
    ),

  // LocalDB 17.0.1000.7, levels 100-170: comments may split FOR SYSTEM_TIME.
  // Keep the atomic phrase's existing tree; the split form also accepts comments.
  for_system_time_clause: ($) =>
    seq(
      choice(
        $.keyword_for_system_time,
        alias($._separated_for_system_time, $.keyword_for_system_time),
      ),
      $.system_time_qualifier,
    ),
  _separated_for_system_time: ($) => seq($.keyword_for, $.keyword_system_time),

  system_time_qualifier: ($) =>
    choice(
      seq($.keyword_as, $.keyword_of, $._expression),
      seq($.keyword_from, $._expression, $.keyword_to, $._expression),
      seq($.keyword_between, $._expression, $.keyword_and, $._expression),
      seq($.keyword_contained, $.keyword_in, paren_pair($._expression, $._expression)),
      $.keyword_all,
    ),

  // OPENDATASOURCE('provider', 'init string').database.schema.name — the
  // one rowset function whose result is followed by a dotted object
  // suffix rather than used as-is. Modeled as its own rule rather than
  // generalizing `invocation` to accept a trailing dotted suffix, which
  // reaches `object_reference` from a new position and is the state-space
  // blowup the `apply_join` comment above documents from experience.
  opendatasource_reference: ($) =>
    seq(
      $.keyword_opendatasource,
      paren_pair($._expression, $._expression),
      '.',
      field('database', $.identifier),
      '.',
      field('schema', $.identifier),
      '.',
      field('name', $.identifier),
    ),

  // CHANGETABLE(CHANGES table, last_sync_version) AS ct
  // CHANGETABLE(VERSION table, (pk_columns), (pk_values)) AS ct
  // The first argument is the bare keyword CHANGES or VERSION followed by
  // a table reference, which is not an expression, so this can't be an
  // ordinary invocation the way OPENROWSET/OPENQUERY/OPENJSON are.
  changetable: ($) =>
    seq(
      $.keyword_changetable,
      wrapped_in_parenthesis(
        seq(
          choice($.keyword_changes, $.keyword_version),
          $.object_reference,
          ',',
          // `$.list` (a parenthesized expression list, for VERSION's pk-column
          // and pk-value lists) is already one of `_expression`'s own
          // alternatives, so no separate branch is needed here.
          comma_list($._expression, true),
        ),
      ),
    ),

  // A relation with an optional trailing table hint, e.g. `dbo.t AS x WITH
  // (NOLOCK)`, OPENJSON's schema followed by its own alias:
  // `OPENJSON(@j) WITH (a INT '$.a') AS j`, or TABLESAMPLE. The schema and
  // TABLESAMPLE sit here, after `relation` has reduced, rather than inside
  // `relation` next to the invocation: `relation` is prec.right, so an
  // alternative inside it wins the `WITH (` outright and a table hint
  // after an un-aliased function call (`FROM dbo.f(1) WITH (NOLOCK)`) is
  // read as a column list with an empty type. From this state the two are
  // an ordinary LR(1) choice — a hint item is an identifier followed by
  // `,` or `)`, a schema column is an identifier followed by a type.
  _relation_with_hint: ($) =>
    seq(
      $.relation,
      // TABLESAMPLE precedes a table hint and is independent of it — `FROM
      // t TABLESAMPLE (10 PERCENT) WITH (NOLOCK)` is valid — so it is its
      // own optional slot ahead of the table_hint/openjson_schema choice,
      // not one more alternative inside that choice's mutual exclusion.
      optional($.tablesample_clause),
      optional(
        choice(
          $.table_hint,
          seq($.openjson_schema, aliased_with_columns($)),
          seq($.openxml_table_schema, aliased_with_columns($)),
        ),
      ),
    ),

  // OPENJSON(...) WITH (name type ['path'] [AS JSON] [, ...]) — the
  // explicit schema of OPENJSON's result. PREDICT shares it with nullable/collated columns;
  // the constraint layer keeps those additions and OPENXML's table schema on their own functions.
  openxml_table_schema: ($) => seq($.keyword_with, $.object_reference),

  openjson_schema: ($) => seq($.keyword_with, paren_list($.openjson_column, true)),

  openjson_column: ($) =>
    seq(
      field('name', $.identifier),
      field('type', $._type),
      optional(field('path', $.literal)),
      optional(seq($.keyword_collate, $.identifier)),
      optional(choice($.keyword_null, seq($.keyword_not, $.keyword_null))),
      optional(seq($.keyword_as, $.keyword_json)),
    ),

  // TABLESAMPLE [SYSTEM] (n [PERCENT | ROWS]) [REPEATABLE (seed)]
  //
  // TABLESAMPLE collides with an AS-less table alias the same way the
  // join hints (`join_hint`, above) do: `FROM t tablesample` reads
  // TABLESAMPLE as this clause rather than as the table's alias, and
  // there is no later token that can change that, unlike the FOR
  // SYSTEM_TIME/PERIOD FOR SYSTEM_TIME collisions this file otherwise
  // resolves with an atomic token — TABLESAMPLE genuinely is a single
  // word here, and this clause's own first alternative already needs to
  // be exactly that word. `FROM t AS tablesample TABLESAMPLE (...)` is
  // the workaround: after an explicit AS, only `identifier` is a valid
  // symbol, so the word lexes as a plain alias there.
  tablesample_clause: ($) =>
    seq(
      $.keyword_tablesample,
      optional($.keyword_system),
      wrapped_in_parenthesis(
        seq($._expression, optional(choice($.keyword_percent, $.keyword_rows))),
      ),
      optional(seq($.keyword_repeatable, wrapped_in_parenthesis($._expression))),
    ),

  values: ($) => seq($.keyword_values, comma_list($.list, true)),

  join: ($) =>
    seq(
      optional(
        seq(
          choice(
            seq($.keyword_left, optional($.keyword_outer)),
            seq($.keyword_right, optional($.keyword_outer)),
            seq($.keyword_full, optional($.keyword_outer)),
            $.keyword_inner,
          ),
          optional($.join_hint),
        ),
      ),
      $.keyword_join,
      $._relation_with_hint,
      optional($.join),
      $.keyword_on,
      field('predicate', $._expression),
    ),

  // { HASH | LOOP | MERGE | REMOTE | REDUCE | REPLICATE | REDISTRIBUTE } before JOIN: a
  // physical join hint, its own node because a linter wants to flag it.
  // The hint is only accepted after a join type. A bare `FROM a HASH JOIN
  // b` would make HASH, LOOP and REMOTE keywords in the position an
  // AS-less alias occupies, so `FROM dbo.t hash` would stop parsing and
  // `FROM dbo.a remote JOIN dbo.b` would silently lose its alias; and a
  // bare MERGE is also a MERGE statement starting after an unterminated
  // FROM, which a `conflicts` entry on `from` resolves at triple the
  // generate time. The untyped spellings are the join forms the grammar
  // does not parse.
  join_hint: ($) =>
    choice(
      $.keyword_hash,
      $.keyword_loop,
      $.keyword_merge,
      $.keyword_remote,
      $.keyword_reduce,
      $.keyword_replicate,
      $.keyword_redistribute,
    ),

  cross_join: ($) => seq($.keyword_cross, $.keyword_join, $._relation_with_hint),

  // T-SQL CROSS APPLY / OUTER APPLY — a correlated join evaluated per row of
  // the outer table. No ON predicate. CROSS APPLY excludes rows where the
  // right side returns empty; OUTER APPLY produces NULLs (like LEFT JOIN).
  apply_join: ($) =>
    prec.right(
      seq(
        choice(seq($.keyword_cross, $.keyword_apply), seq($.keyword_outer, $.keyword_apply)),
        // No bare object_reference target: reaching object_reference from here
        // multiplies the parser's state space enough that generate does not
        // finish, and APPLY on a plain table (rather than a function or
        // subquery) has no practical use in T-SQL. A parenthesized VALUES
        // list is the usual unpivot idiom:
        // CROSS APPLY (VALUES (t.a), (t.b)) AS v(x).
        choice(
          $.subquery,
          seq($.invocation, optional($.openjson_schema)),
          seq('::', $.invocation),
          wrapped_in_parenthesis($.values),
        ),
        aliased_with_columns($),
      ),
    ),

  // table_source PIVOT ( aggregate(column) FOR column IN (value [, ...]) ) [AS] alias
  pivot_clause: ($) =>
    prec.right(
      seq(
        $.keyword_pivot,
        wrapped_in_parenthesis(
          seq(
            $.invocation,
            $.keyword_for,
            alias($._qualified_field, $.field),
            $.keyword_in,
            paren_list($.identifier, true),
          ),
        ),
        optional($._alias),
      ),
    ),

  // table_source UNPIVOT ( value_column FOR pivot_column IN (column [, ...]) ) [AS] alias
  unpivot_clause: ($) =>
    prec.right(
      seq(
        $.keyword_unpivot,
        wrapped_in_parenthesis(
          seq(
            $.identifier,
            $.keyword_for,
            $.identifier,
            $.keyword_in,
            paren_list($.identifier, true),
          ),
        ),
        optional($._alias),
      ),
    ),

  where: ($) => seq($.keyword_where, choice(field('predicate', $._expression), $.current_of)),

  // WHERE CURRENT OF [GLOBAL] cursor — a positioned UPDATE or DELETE
  // through an open cursor, in place of a predicate.
  current_of: ($) => seq($.keyword_current, $.keyword_of, optional($.keyword_global), $.identifier),

  // GROUP BY expression [, ...], where an expression may be ROLLUP(...),
  // CUBE(...) — ordinary invocations — or GROUPING SETS (...).
  group_by: ($) =>
    prec.right(
      seq(
        $.keyword_group,
        $.keyword_by,
        comma_list(choice($._expression, $.grouping_sets), true),
        optional(
          seq(
            $.keyword_with,
            choice(
              $.keyword_cube,
              $.keyword_rollup,
              wrapped_in_parenthesis($.keyword_distributed_agg),
            ),
          ),
        ),
      ),
    ),

  grouping_sets: ($) => seq($.keyword_grouping, $.keyword_sets, paren_list($._expression, true)),

  having: ($) => seq($.keyword_having, $._expression),

  order_by: ($) => prec.right(seq($.keyword_order, $.keyword_by, comma_list($.order_target, true))),

  order_target: ($) => seq($._expression, optional($.direction)),
};
