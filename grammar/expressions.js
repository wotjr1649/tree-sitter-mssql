import {
  optional_parenthesis,
  paren_list,
  comma_list,
  wrapped_in_parenthesis,
  IDENTIFIER_START,
  IDENTIFIER_CONTINUE,
} from './helpers.js';

// A class body of `\uXXXX` and `\uXXXX-\uXXXX` items, split into its ASCII and non-ASCII parts.
const splitAscii = (body) => {
  const hex = (cp) => `\\u${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  const item = (a, b) => (a === b ? hex(a) : `${hex(a)}-${hex(b)}`);
  const ascii = [];
  const rest = [];
  for (const [, a, b] of body.matchAll(/\\u([0-9A-F]{4})(?:-\\u([0-9A-F]{4}))?/g)) {
    const lo = parseInt(a, 16);
    const hi = parseInt(b ?? a, 16);
    if (lo < 0x80) ascii.push(item(lo, Math.min(hi, 0x7f)));
    if (hi >= 0x80) rest.push(item(Math.max(lo, 0x80), hi));
  }
  return [ascii.join(''), rest.join('')];
};
const [START_ASCII, START_OTHER] = splitAscii(IDENTIFIER_START);
const [CONTINUE_ASCII, CONTINUE_OTHER] = splitAscii(IDENTIFIER_CONTINUE);
// `[continue]*` written so that ASCII and non-ASCII characters lead to different lexer states: the generated
// lexer then tests ASCII with plain comparisons and binary-searches the Unicode range table only from the first
// non-ASCII character on (tree-sitter#6139). It matches the same strings, so tokens and trees do not change.
const CONTINUE_TAIL = `[${CONTINUE_ASCII}]*([${CONTINUE_OTHER}][${IDENTIFIER_CONTINUE}]*)?`;

export default {
  _expression: ($) =>
    prec(
      1,
      choice(
        $.literal,
        prec(0, alias($._static_reference, $.field)),
        alias($._qualified_field, $.field),
        $.list,
        $.case,
        $.window_function,
        $.subquery,
        $.cast,
        $.exists,
        $.graph_match_predicate,
        $.invocation,
        $.binary_expression,
        $.unary_expression,
        $.between_expression,
        $.parenthesized_expression,
        $.next_value_for,
        $.odbc_function_escape,
        $.method_call,
        $.property_access,
        $.trim,
        $.json_object,
        $.json_array,
        $.ai_generate_embeddings,
      ),
    ),

  // AT TIME ZONE, as a `binary_expression` operator — the same treatment
  // `distinct_from`/`not_distinct_from` (also multi-keyword) already get
  // in the operator map below, rather than a separate expression rule.
  at_time_zone: ($) => seq($.keyword_at, $.keyword_time, $.keyword_zone),

  // TRIM([LEADING | TRAILING | BOTH] [characters FROM] string) — the
  // 2022 form puts a FROM keyword inside the argument list, so TRIM is its
  // own node rather than an invocation. A plain TRIM(x) is this node too:
  // TRIM lexes as a keyword wherever an expression can start.
  trim: ($) => seq($.keyword_trim, wrapped_in_parenthesis($._trim_body)),

  _trim_body: ($) =>
    seq(
      optional(choice($.keyword_leading, $.keyword_trailing, $.keyword_both)),
      optional(seq(field('characters', $._expression), $.keyword_from)),
      field('parameter', $._expression),
    ),

  // JSON_OBJECT('key' : value [, ...] [NULL ON NULL | ABSENT ON NULL] [RETURNING json])
  // JSON_ARRAY(value [, ...] [NULL ON NULL | ABSENT ON NULL] [RETURNING json])
  // The 2022 JSON constructors: a `key : value` pair list and two trailing
  // keyword clauses that no ordinary function call has.
  json_object: ($) =>
    seq(
      $.keyword_json_object,
      wrapped_in_parenthesis(
        seq(comma_list($.json_key_value), optional($._json_constructor_suffix)),
      ),
    ),

  json_key_value: ($) => seq(field('key', $._expression), ':', field('value', $._expression)),

  json_array: ($) =>
    seq(
      $.keyword_json_array,
      wrapped_in_parenthesis(
        seq(optional($._expression_list), optional($._json_constructor_suffix)),
      ),
    ),

  // Reduce constructor clauses before the closing parenthesis; calls share the same suffix.
  _json_constructor_suffix: ($) =>
    choice(seq($.json_null_clause, optional($.returning_clause)), $.returning_clause),

  json_null_clause: ($) =>
    seq(choice($.keyword_null, $.keyword_absent), $.keyword_on, $.keyword_null),

  // RETURNING type — the result type of JSON_OBJECT/JSON_ARRAY (2022) and
  // of JSON_VALUE (2025), where it is the last thing in the argument list.
  returning_clause: ($) => seq($.keyword_returning, $._type),

  // WITH ARRAY WRAPPER — JSON_QUERY's (2025) request to wrap a scalar or
  // object result in an array, the last thing in its argument list.
  json_wrapper_clause: ($) => seq($.keyword_with, $.keyword_array, $.keyword_wrapper),

  // AI_GENERATE_EMBEDDINGS(expression USE MODEL model [PARAMETERS json]) (2025)
  ai_generate_embeddings: ($) =>
    seq($.keyword_ai_generate_embeddings, wrapped_in_parenthesis($._embedding_body)),

  _embedding_body: ($) =>
    seq(
      field('parameter', $._expression),
      $.keyword_use,
      $.keyword_model,
      field('model', $.object_reference),
      optional(seq($.keyword_parameters, field('parameters', $._expression))),
    ),

  // A method call on a parenthesized expression, subquery or call result, applying
  // the XML and CLR methods are applied to a query result:
  //   (SELECT ... FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)')
  // A method on a variable or column (`@x.value(...)`) is an ordinary
  // invocation whose object reference happens to be two-part.
  method_call: ($) =>
    prec(
      1,
      seq(
        $._member_target,
        '.',
        field('method', $.identifier),
        paren_list(field('parameter', $.term)),
      ),
    ),

  // A CLR property read on the same targets: geometry::Point(1, 2, 0).STX,
  // @g.STCentroid().STX. A property on a variable or column is a `field`, also
  // when parenthesized: `(@g).STX` keeps its field tree through the lower dynamic precedence.
  property_access: ($) =>
    prec.dynamic(-1, prec.right(1, seq($._member_target, '.', field('property', $.identifier)))),

  _member_target: ($) =>
    choice(
      $.subquery,
      $.parenthesized_expression,
      $.invocation,
      $.cast,
      $.case,
      $.window_function,
      $.odbc_function_escape,
      $.trim,
      $.json_object,
      $.json_array,
      $.ai_generate_embeddings,
      $.method_call,
      $.property_access,
    ),

  // ODBC scalar-function escape sequence, e.g. {fn OCTET_LENGTH(@x)}.
  // A compatibility form for drivers that don't speak T-SQL's own function
  // syntax directly; SQL Server unwraps it and evaluates the call inside.
  odbc_function_escape: ($) => seq('{', $.keyword_fn, $.invocation, '}'),

  // NEXT VALUE FOR sequence
  next_value_for: ($) => seq($.keyword_next, $.keyword_value, $.keyword_for, $.object_reference),

  // Up to four parts: server.database.schema.name. A linked-server
  // reference is the only place the fourth part appears. Any middle part
  // may be omitted to mean "the default", leaving two consecutive dots
  // (`mydb..mytable`, `srv.db..t`) — the omitted field is left absent
  // rather than filled with a sentinel, so consumers can tell "defaulted"
  // from "named" by field presence.
  object_reference: ($) =>
    choice(
      seq(
        field('server', $.identifier),
        '.',
        field('database', $.identifier),
        '.',
        field('schema', $.identifier),
        '.',
        field('name', $.identifier),
      ),
      seq(
        field('server', $.identifier),
        '.',
        field('database', $.identifier),
        '.',
        '.',
        field('name', $.identifier),
      ),
      seq(
        field('server', $.identifier),
        '.',
        '.',
        field('schema', $.identifier),
        '.',
        field('name', $.identifier),
      ),
      seq(field('server', $.identifier), '.', '.', '.', field('name', $.identifier)),
      seq(
        field('database', $.identifier),
        '.',
        field('schema', $.identifier),
        '.',
        field('name', $.identifier),
      ),
      seq(field('database', $.identifier), '.', '.', field('name', $.identifier)),
      seq(field('schema', $.identifier), '.', field('name', $.identifier)),
      field('name', $.identifier),
    ),

  field: ($) => field('name', $.identifier),

  _qualified_field: ($) =>
    seq(optional(seq(optional_parenthesis($.object_reference), '.')), field('name', $.identifier)),

  // CASE input WHEN value THEN result ... [ELSE result] END
  // CASE WHEN predicate THEN result ... [ELSE result] END
  // Each WHEN branch is a named node so a consumer can count it as a
  // decision point.
  case: ($) => seq($.keyword_case, $._case_body, $.keyword_end),

  _case_body: ($) =>
    seq(
      optional(field('input', $._expression)),
      repeat1($.when_clause),
      optional(seq($.keyword_else, field('else', $._expression))),
    ),

  when_clause: ($) =>
    seq(
      $.keyword_when,
      field('condition', $._expression),
      $.keyword_then,
      field('result', $._expression),
    ),

  // CAST/TRY_CAST and PARSE/TRY_PARSE share the AS-type shape. Only PARSE accepts USING;
  // the constraint layer checks that boundary without duplicating the type grammar.
  cast: ($) =>
    seq(
      field(
        'name',
        choice($.keyword_cast, $.keyword_try_cast, $.keyword_parse, $.keyword_try_parse),
      ),
      wrapped_in_parenthesis($._cast_body),
    ),

  _cast_body: ($) =>
    seq(
      field('parameter', $._expression),
      $.keyword_as,
      $._type,
      // PARSE's culture is any scalar expression (parse-culture/*).
      optional(seq($.keyword_using, $._expression)),
    ),

  exists: ($) => seq($.keyword_exists, $.subquery),

  // MATCH(...) — a graph-table predicate (SQL Server 2017). The arrow
  // pattern (-()->, <-()-) is modeled explicitly rather than left to the
  // ordinary expression grammar: `-`, `(`, `)` and `>` all already lex as
  // operators, so falling through to _expression would produce a plausible
  // but meaningless binary_expression tree instead of a clean parse.
  graph_match_predicate: ($) => seq($.keyword_match, wrapped_in_parenthesis($.graph_match_expr)),

  graph_match_expr: ($) =>
    seq(
      choice($.graph_shortest_path, $.graph_path, $.graph_last_node_comparison),
      repeat(
        seq(
          choice(',', $.keyword_and),
          choice($.graph_shortest_path, $.graph_path, $.graph_last_node_comparison),
        ),
      ),
    ),

  graph_last_node: ($) => seq($.keyword_last_node, wrapped_in_parenthesis($.identifier)),

  graph_last_node_comparison: ($) => seq($.graph_last_node, '=', $.graph_last_node),

  // SHORTEST_PATH repeats a parenthesized hop group with + or {1, upper_bound}.
  // Keep the legacy path+ alternative so existing clean trees remain unchanged.
  graph_shortest_path: ($) =>
    seq(
      $.keyword_shortest_path,
      wrapped_in_parenthesis(
        choice(
          seq($.graph_path, '+'),
          seq(
            field('node', alias($._graph_identifier, $.identifier)),
            wrapped_in_parenthesis(repeat1($.graph_hop)),
            $._graph_quantifier,
          ),
          seq(
            wrapped_in_parenthesis(
              seq(
                field('node', alias($._graph_identifier, $.identifier)),
                repeat1($._graph_reverse_hop),
              ),
            ),
            $._graph_quantifier,
            field('node', alias($._graph_identifier, $.identifier)),
          ),
        ),
      ),
    ),

  _graph_quantifier: ($) =>
    choice(
      '+',
      seq('{', alias($._natural_number, $.literal), ',', alias($._natural_number, $.literal), '}'),
    ),

  _graph_reverse_hop: ($) => seq('<-', wrapped_in_parenthesis($._graph_edge_names), '-'),

  // node -(edge)-> node [ -(edge)-> node ... ], or the reverse <-(edge)-
  // form. Each hop is one edge traversal; a path chains one or more.
  graph_path: ($) =>
    seq(
      field('node', choice(alias($._graph_identifier, $.identifier), $.graph_last_node)),
      repeat1($.graph_hop),
    ),

  graph_hop: ($) =>
    seq(
      choice(
        seq('-', wrapped_in_parenthesis($._graph_edge_names), '->'),
        seq('<-', wrapped_in_parenthesis($._graph_edge_names), '-'),
      ),
      field('node', choice(alias($._graph_identifier, $.identifier), $.graph_last_node)),
    ),

  // One or more `|`-separated edge-table names — a polymorphic edge
  // pattern spanning heterogeneous edge tables, e.g. `-(led_by|reports_to)->`.
  _graph_edge_names: ($) =>
    seq(
      field('edge', alias($._graph_identifier, $.identifier)),
      repeat(seq('|', field('edge', alias($._graph_identifier, $.identifier)))),
    ),

  // name(args). `DEFAULT` is a legal argument to a procedure or function
  // call, and STRING_AGG takes a WITHIN GROUP (ORDER BY ...) suffix. The
  // argument list may end in `RETURNING type` (JSON_VALUE, 2025) or in
  // JSON_QUERY's `WITH ARRAY WRAPPER` (2025).
  invocation: ($) =>
    prec(
      1,
      seq(
        choice($.object_reference, alias($._static_reference, $.object_reference)),
        $._invocation_arguments,
        optional($._invocation_within_group),
      ),
    ),

  _invocation_within_group: ($) =>
    seq(
      $.keyword_within,
      $.keyword_group,
      wrapped_in_parenthesis(choice($.order_by, seq($.keyword_graph, $.keyword_path))),
    ),

  // Reduce the argument list before the optional suffix to share expression states.
  _invocation_arguments: ($) =>
    wrapped_in_parenthesis(
      seq(optional($._invocation_argument_list), optional($._invocation_suffix)),
    ),
  // A nonempty suffix avoids expanding every optional clause in each argument state.
  _invocation_suffix: ($) =>
    choice(
      seq($.order_by, optional($._json_constructor_suffix), optional($.json_wrapper_clause)),
      seq($._json_constructor_suffix, optional($.json_wrapper_clause)),
      $.json_wrapper_clause,
    ),

  // JSON aggregates share the existing argument reduction and json_key_value node.
  // Function-specific argument and suffix boundaries are checked by tree-check.
  _invocation_argument_list: ($) =>
    comma_list(
      seq(
        optional($.keyword_distinct),
        field(
          'parameter',
          choice(
            $.term,
            $.json_key_value,
            alias($._rowset_connection, $.term),
            $.keyword_default,
            alias($._fulltext_language, $.term),
            alias($._type_target, $.term),
          ),
        ),
      ),
      true,
    ),

  // The target of CONVERT and TRY_CONVERT, which parse as invocations, when it has no reading as a
  // column and an alias: `CONVERT(national char varying(5), x)`, `CONVERT(double precision(5), x)`,
  // or `CONTENT`/`DOCUMENT` with a qualified schema collection in `CONVERT(xml(CONTENT dbo.s), x)`.
  // The scanner places _type_target_start only before those word sequences, so `f(char)`,
  // `CONVERT(char varying, x)` and `xml(CONTENT s)` keep their trees and keyword tokens never
  // compete with names elsewhere. tree-check rejects the shape outside a CONVERT target.
  _type_target: ($) =>
    seq(
      $._type_target_start,
      choice(
        field('value', choice($.varchar, $.nvarchar, $.nchar, $.varbinary, $.double)),
        seq(field('value', $.keyword_ntext), $._type_arguments_open, ')'),
        seq(choice($.keyword_content, $.keyword_document), field('value', $.object_reference)),
      ),
    ),

  // Match the existing LANGUAGE 'name' term/field/alias tree also for LCIDs and variables.
  _fulltext_language: ($) =>
    seq(
      field('value', alias($._fulltext_language_field, $.field)),
      field('alias', choice($.literal, $.identifier)),
    ),
  _fulltext_language_field: ($) => field('name', alias($.keyword_language, $.identifier)),

  _static_reference: ($) =>
    seq(field('schema', $.object_reference), '::', field('name', $.object_reference)),

  // The first value spells out `literal`'s alternatives as aliases rather than `$.literal`: the `;` is then
  // decided on the literal's own token, so after an ordinary literal argument the state holds only the unit
  // reduction to `_expression`, which the generator drops. Keep the list in step with `literal`.
  _rowset_connection: ($) =>
    prec.right(
      seq(
        field(
          'value',
          choice(
            alias($._integer, $.literal),
            alias($._decimal_number, $.literal),
            alias($._single_quote_string, $.literal),
            alias($._money, $.literal),
            alias($._rowset_literal, $.literal),
          ),
        ),
        ';',
        optional($.literal),
        ';',
        optional($.literal),
      ),
    ),

  _rowset_literal: ($) =>
    choice(
      $.keyword_null,
      seq(
        '{',
        alias($._odbc_date_kind, $.identifier),
        alias($._single_quote_string, $.literal),
        '}',
      ),
    ),

  parenthesized_expression: ($) => prec(2, wrapped_in_parenthesis($._expression)),

  // Bitwise operators. SQL Server groups `~` above `* / %`, and `+ - & ^ |`
  // as one left-associative level below that — so `^` and `op_other` (`|`,
  // `&`) share `binary_plus` with `+`/`-` rather than sitting above `*`.
  op_other: (_) => token(choice('|', '&')),

  binary_expression: ($) =>
    choice(
      ...[
        ['+', 'binary_plus'],
        ['-', 'binary_plus'],
        ['*', 'binary_times'],
        ['/', 'binary_times'],
        ['%', 'binary_times'],
        ['^', 'binary_plus'],
        ['<<', 'binary_plus'],
        ['>>', 'binary_plus'],
        ['||', 'binary_plus'],
        ['=', 'binary_relation'],
        ['<', 'binary_relation'],
        [choice('<=', alias($._spaced_less_equal, '<=')), 'binary_relation'],
        [choice('!=', alias($._spaced_not_equal, '!=')), 'binary_relation'],
        [choice('>=', alias($._spaced_greater_equal, '>=')), 'binary_relation'],
        ['>', 'binary_relation'],
        [choice('<>', alias($._spaced_not_equal_alt, '<>')), 'binary_relation'],
        [choice('!<', alias($._spaced_not_less, '!<')), 'binary_relation'],
        [choice('!>', alias($._spaced_not_greater, '!>')), 'binary_relation'],
        [$.op_other, 'binary_plus'],
        [$.keyword_is, 'binary_is'],
        [$.is_not, 'binary_is'],
        [$.keyword_collate, 'postfix_modifier'],
        [$.keyword_like, 'pattern_matching'],
        [$.not_like, 'pattern_matching'],
        // A left-associative LIKE suffix; tree-check requires LIKE/NOT LIKE on its left.
        [$.keyword_escape, 'pattern_matching'],
        // binary_is precedence disambiguates `(is not distinct from)` from an
        // `is (not distinct from)` with a unary `not`
        [$.distinct_from, 'binary_is'],
        [$.not_distinct_from, 'binary_is'],
        // AT TIME ZONE — same precedence family as COLLATE, the closest
        // existing analogue (a postfix modifier over an expression). Left
        // associative, so it chains: `d AT TIME ZONE 'UTC' AT TIME ZONE
        // 'Eastern Standard Time'`.
        [$.at_time_zone, 'postfix_modifier'],
      ].map(([operator, precedence]) =>
        prec.left(
          precedence,
          seq(
            field('left', $._expression),
            field('operator', operator),
            field('right', $._expression),
          ),
        ),
      ),
      ...[
        [$.keyword_and, 'clause_connective'],
        [$.keyword_or, 'clause_disjunctive'],
      ].map(([operator, precedence]) =>
        prec.left(
          precedence,
          seq(
            field('left', $._expression),
            field('operator', operator),
            field('right', $._expression),
          ),
        ),
      ),
      ...[
        [$.keyword_in, 'binary_in'],
        [$.not_in, 'binary_in'],
      ].map(([operator, precedence]) =>
        prec.left(
          precedence,
          seq(
            field('left', $._expression),
            field('operator', operator),
            field('right', choice($.list, $.subquery)),
          ),
        ),
      ),
    ),

  unary_expression: ($) =>
    choice(
      // `keyword_not` sits at `logical_not`, below every comparison level, so
      // `NOT a = b` negates the whole comparison rather than just `a`.
      // `ANY`/`SOME`/`ALL` stay at the high `unary_not` level — they bind to
      // a subquery immediately after a comparison operator (`a = ANY (...)`),
      // and moving them down would break that.
      prec.left(
        'logical_not',
        seq(field('operator', $.keyword_not), field('operand', $._expression)),
      ),
      ...[
        [$.keyword_any, 'unary_not'],
        [$.keyword_some, 'unary_not'],
        [$.keyword_all, 'unary_not'],
        ['-', 'unary_sign'],
        ['+', 'unary_sign'],
        ['~', 'unary_sign'],
      ].map(([operator, precedence]) =>
        prec.left(precedence, seq(field('operator', operator), field('operand', $._expression))),
      ),
    ),

  _between_operator: ($) => seq(optional($.keyword_not), $.keyword_between),

  between_expression: ($) =>
    prec.left(
      'between',
      seq(
        field('left', $._expression),
        field('operator', $._between_operator),
        field('low', $._expression),
        $.keyword_and,
        field('high', $._expression),
      ),
    ),

  not_in: ($) => seq($.keyword_not, $.keyword_in),

  // No leading CTE: `FROM (WITH c AS (SELECT 1) SELECT 1) d` and
  // `WHERE id IN (WITH c AS (SELECT 1) SELECT 1)` are not legal T-SQL.
  subquery: ($) => wrapped_in_parenthesis($._query_expression),

  list: ($) => wrapped_in_parenthesis(optional($._expression_list)),

  // JSON_ARRAY and parenthesized lists share the same nonempty expression sequence.
  _expression_list: ($) => comma_list($._expression, true),

  literal: ($) =>
    prec(
      2,
      choice(
        $._integer,
        $._decimal_number,
        $._single_quote_string,
        $._money,
        $.keyword_null,
        seq(
          '{',
          alias($._odbc_date_kind, $.identifier),
          alias($._single_quote_string, $.literal),
          '}',
        ),
      ),
    ),
  // ODBC date/time and GUID escapes share the existing literal shape.
  _odbc_date_kind: (_) => /[dD]|[tT]|[tT][sS]|[gG][uU][iI][dD]/,
  // The sign follows the currency symbol; `$action` remains an identifier.
  _money: (_) => /\$[+-]?\d+(,\d{3})*(\.\d+)?/,
  // Character string, optionally with the N prefix for nvarchar. A quote
  // inside the string is doubled; there is no backslash escaping. Only an upper-case N is a
  // prefix: SQL Server reads `n'x'` as the name n followed by a string (exec-dynamic-sql probes).
  _single_quote_string: (_) => /N?'([^']|'')*'/,
  _natural_number: (_) => /\d+/,
  // Decimal integers and hexadecimal binary literals (`0x4D5A`, `0x`).
  _integer: (_) => /(0[xX][0-9A-Fa-f]*(\\\r?\n[0-9A-Fa-f]+)*)|(\d+)/,
  _decimal_number: (_) => /((\d+\.\d*|\.\d+)([eE][+-]?\d+)?)|(\d+[eE][+-]?\d+)/,

  identifier: ($) =>
    choice(
      $._identifier,
      $._bracketed_identifier,
      $._double_quote_string,
      $._tsql_parameter,
      $._temporary_table,
      // These pseudo-identifiers share one token without changing their identifier nodes.
      $._dollar_identifier,
      $._dollar_graph,
      // $(var): a SQLCMD scripting variable, substituted by the sqlcmd/SSMS
      // client before the batch reaches the server. Textual substitution, so
      // it can appear anywhere an identifier or literal can — modeled as one
      // more identifier spelling rather than a distinct node, the same
      // treatment as every other identifier variant here.
      $._sqlcmd_variable,
    ),
  // The identifier spellings an alias accepts: all of `identifier` except variables. SQL Server
  // rejects `AS @a`, `AS @@a` and an AS-less `@a` as column, table and MERGE aliases (Msg 102,
  // LocalDB 17.0.1000.7, levels 100-170); `#t`, `[@a]` and quoted names are accepted.
  _alias_name: ($) =>
    choice(
      $._identifier,
      $._bracketed_identifier,
      $._double_quote_string,
      $._temporary_table,
      $._dollar_identifier,
      $._sqlcmd_variable,
    ),
  // A regular identifier: letters, digits, `_`, `#` and `$` after the first
  // character, per SQL Server's identifier rules (`addr##1` is legal).
  _identifier: (_) =>
    new RegExp(`[${START_ASCII}]${CONTINUE_TAIL}|[${START_OTHER}][${IDENTIFIER_CONTINUE}]*`),
  // `@` then continuation characters: variables (`@a`, `@1`, a bare `@`) and system
  // variables (`@@ROWCOUNT`) alike, since `@` is itself a continuation character.
  _tsql_parameter: (_) => new RegExp(`@${CONTINUE_TAIL}`),
  // `#` then continuation characters: `#t`, `##t`, `#1`, a bare `#`.
  _temporary_table: (_) => new RegExp(`#${CONTINUE_TAIL}`),
  _bracketed_identifier: (_) => /\[([^\]]|\]\])+\]/,
  // "quoted identifier" — a string only when QUOTED_IDENTIFIER is OFF,
  // which the grammar does not track. A double quote inside is doubled to
  // escape it, the same convention `_bracketed_identifier` follows for `]]`.
  _double_quote_string: (_) => /"([^"]|"")+"/,
  _dollar_identifier: (_) =>
    /(\$[aA][cC][tT][iI][oO][nN]|\$[pP][aA][rR][tT][iI][tT][iI][oO][nN]|\$[iI][dD][eE][nN][tT][iI][tT][yY]|\$[rR][oO][wW][gG][uU][iI][dD])/,
  _dollar_graph: (_) => /\$([nN][oO][dD][eE]|[eE][dD][gG][eE]|[fF][rR][oO][mM]|[tT][oO])_[iI][dD]/,
  _sqlcmd_variable: (_) => /\$\([A-Za-z_][0-9A-Za-z_]*\)/,
};
