import keyword_rules from './grammar/keywords.js';
import type_rules from './grammar/types.js';
import column_list_rules from './grammar/column-lists.js';
import expression_rules from './grammar/expressions.js';
import transaction_rules from './grammar/transactions.js';
import statement_rules from './grammar/statements/index.js';
import { sqlcmd_command } from './grammar/helpers.js';

export default grammar({
  name: 'mssql',

  // Engine-measured token separators: oracle/data/probes/metamorphic-whitespace.jsonl, levels 100-170.
  extras: ($) => [
    // The common separators again, each with its own precedence, so the generated lexer gives each a separate
    // single-character transition and tests it first instead of binary-searching the full set below.
    token(prec(4, ' ')),
    token(prec(3, '\n')),
    token(prec(2, '\r')),
    token(prec(1, '\t')),
    // oxlint-disable-next-line no-control-regex -- SQL Server accepts these controls as token separators.
    /[\u0000-\u0020\u0085\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000]/,
    $.comment,
    $.marginalia,
  ],

  // The block comment is lexed by src/scanner.c rather than a regex because
  // T-SQL block comments nest, and a regex cannot match balanced nesting.
  // The scanner returns `_unterminated_comment` for a `/*` that never closes;
  // no rule accepts it, so the rest of the input becomes one ERROR node.
  // `_sqlcmd_boundary` is a zero-width check that a sqlcmd command name is
  // followed by whitespace or the end of input; `_sqlcmd_argument` and
  // `_sqlcmd_inline` check that a command's argument is on the same line, and
  // `_sqlcmd_empty` marks a `:!!` with nothing after it on its line. A
  // regular expression cannot express either without consuming characters.
  externals: ($) => [
    $.marginalia,
    $._unterminated_comment,
    $._sqlcmd_boundary,
    $._sqlcmd_argument,
    $._sqlcmd_inline,
    $._sqlcmd_empty,
    $._hint_integer,
    $._hint_numeric,
    $._spaced_not_equal,
    $._spaced_less_equal,
    $._spaced_greater_equal,
    $._spaced_not_equal_alt,
    $._spaced_not_less,
    $._spaced_not_greater,
    $._else_semicolon,
    // Service Broker queue option names (aliased to identifier). As scanner tokens they neither block the
    // keyword extraction of EXEC, EXECUTE and DROP, which are valid beside them, nor add main-lexer states,
    // and error recovery reads them as plain identifiers.
    $._queue_activation,
    $._queue_retention,
    $._queue_poison,
    $._queue_status,
    $._queue_procedure,
    $._queue_readers,
    // Zero-width, before a CONVERT target the column-and-alias reading cannot take: a type name of
    // several words with a length or a third word, or CONTENT/DOCUMENT and a qualified XML schema
    // collection (see _type_target).
    $._type_target_start,
  ],

  // Every entry arbitrates a real fork the parser must carry a few tokens
  // before it can settle; tree-sitter reports any that stop being needed
  // as "unnecessary conflicts" on generate, and those are removed.
  conflicts: ($) => [
    // A closing parenthesis may end the scalar subquery before an outer comparison or alias.
    [$._query_expression, $.query_specification],
    [$._query_expression],
    [$._select_statement],
    [$.query_specification, $._select_statement],
    // Space-separated hints and a rowset schema share the identifier prefix.
    [$.table_hint_item, $.openjson_column],
    // A comma may continue this filegroup or start the next FILEGROUP.
    [$.database_filegroup],
    // `a.b` — the prefix of a qualified column vs. an object reference.
    [$.object_reference, $._qualified_field],
    // `a.b.c.d` — how many parts belong to the reference.
    [$.object_reference],
    // `x BETWEEN a AND b` vs. `x BETWEEN (a AND b)`.
    [$.between_expression, $.binary_expression],
    // A `(` after a DBCC command may open its argument list or start the
    // next statement; a `WITH` after RAISERROR, an
    // unterminated CREATE MESSAGE TYPE's VALIDATION clause, TRUNCATE
    // TABLE, CREATE QUEUE (when its ON filegroup is omitted), ALTER QUEUE's
    // REBUILD/REORGANIZE, ALTER ASSEMBLY, ALTER FULLTEXT CATALOG's REBUILD,
    // ALTER FULLTEXT INDEX's SET/ADD/DROP, or ALTER ROUTE may be its own
    // option list (or WITH SCHEMA COLLECTION suffix) or the next
    // statement's CTE.
    [$.dbcc_statement],
    [$.raiserror_statement],
    [$.create_message_type],
    [$.create_queue],
    [$.truncate_statement],
    [$.alter_queue],
    [$.alter_service],
    [$.alter_message_type],
    [$.signature_signer],
    [$.alter_assembly],
    [$.alter_fulltext_catalog],
    [$.alter_fulltext_index],
    [$.alter_route],
    // `OUTPUT a, b INTO t` — where the term list ends.
    [$.output_clause],
    // `FROM t WITH` — a table hint or the next statement's CTE.
    [$._relation_with_hint],
    // FOR may begin a graph path modifier or the query's trailing FOR clause.
    [$.relation],
    // `SELECT a b` — `b` may be an alias or continue the expression.
    [$.term],
    // A cursor variable starts with a parameter token, like table variables and named cursors.
    [$.identifier, $.var_declaration],
    // Keep an empty AS body open as a fork until a leading semicolon is disambiguated.
    [$.procedure_body],
  ],

  precedences: (_) => [
    [
      'postfix_modifier',
      'unary_not',
      'unary_sign',
      'binary_times',
      'binary_plus',
      'default_value',
      'binary_in',
      'binary_relation',
      // IS [NOT] NULL and IS [NOT] DISTINCT FROM are comparison predicates, so
      // they take whole arithmetic operands: `a + b IS NULL` is
      // `(a + b) IS NULL`.
      'binary_is',
      'pattern_matching',
      'between',
      'logical_not',
      'clause_connective',
      'clause_disjunctive',
    ],
  ],

  // Aliased helpers stay factored to preserve their trees and fields.
  inline: ($) => [
    $._semicolon,
    $._alter_database_file,
    $._alter_service_contracts,
    $._alter_statement,
    $._audit_specification_target,
    $._check_option,
    $._column_alias,
    $._column_key_constraint,
    $._create_statement,
    $._current_row,
    $._database_encryptor,
    $._ddl_statement,
    $._delete_statement,
    $._dml_write,
    $._drop_event_clause,
    $._drop_statement,
    $._drop_target_clause,
    $._event_notification_scope,
    $._exec_option,
    $._forceseek_hint,
    $._graph_edge_names,
    $._graph_quantifier,
    $._graph_reverse_hop,
    $._hint_index,
    $._if_exists,
    $._index_filestream,
    $._index_hint,
    $._index_kind,
    $._insert_statement,
    $._key_encryptor_continuation,
    $._merge_statement,
    $._merge_when_clause,
    $._member_target,
    $._not_null,
    $._or_alter,
    $._period_phrase,
    $._permission_name,
    $._procedure_arguments,
    $._queue_common_option,
    $._security_predicate_body,
    $._spatial_hint,
    $._sqlcmd_exit_query,
    $._table_hint_list,
    $._transaction_keyword,
    $._update_statement,
    $._workload_group_using,
    $._xml_path_length,
    $._xml_type,
    $._type,
  ],

  word: ($) => $._identifier,

  rules: {
    // A script is a sequence of batches — real T-SQL semantics, since `GO`
    // is a client-tool separator that sends everything before it to the
    // server as one unit before starting the next (see `go_statement`
    // below). Grouping by batch, rather than leaving `go_statement` a flat
    // sibling of `statement`, is what lets a consumer iterate a script's
    // batches directly instead of re-deriving them by scanning for
    // `go_statement` and slicing.
    program: ($) => repeat($.batch),
    // Keep table-name reductions separate from the broader identifier follow sets for reuse.
    _create_table_identifier: expression_rules.identifier,
    // Graph MATCH names: their follow set (`<-`, `|`) stays out of the shared identifier states, whose lex
    // mode must match the state after a reused name for incremental reuse.
    _graph_identifier: expression_rules.identifier,
    _create_table_name: ($) =>
      expression_rules.object_reference(
        new Proxy($, {
          get: (target, prop) =>
            prop === 'identifier' ? alias($._create_table_identifier, $.identifier) : target[prop],
        }),
      ),

    // Empty statements are anonymous `;` tokens, preserving existing statement ranges.
    // Each statement/block may be terminated by `;`; only the batch's last
    // one may instead (or additionally) be closed by `GO`, which is why the
    // trailing `go_statement` sits outside the `repeat1` rather than beside
    // `;` on every item — `;` doesn't end a batch, `GO` always does. A bare
    // `GO` with nothing before it (consecutive `GO`s, or a script that
    // opens with one) is the second alternative, since `repeat1` cannot
    // itself be empty.
    batch: ($) =>
      choice(
        prec.right(
          seq(
            choice(
              repeat1($._batch_item),
              seq(alias($._implicit_execute_statement, $.statement), repeat($._batch_item)),
            ),
            optional($.go_statement),
          ),
        ),
        $.go_statement,
      ),

    // A statement terminator. The scanner lexes a `;` that is followed by ELSE as
    // `_else_semicolon` (see else_clause); every other place that accepts `;`
    // after a statement accepts it too, so one token kind never narrows a
    // lookahead set and the parse table does not split its states.
    _semicolon: ($) => choice(';', alias($._else_semicolon, ';')),

    _batch_item: ($) =>
      choice(
        prec.right(seq(choice($.statement, $.block), optional($._semicolon))),
        $._semicolon,
        $.sqlcmd_setvar,
        $.sqlcmd_include,
        $.sqlcmd_on_error,
        $.sqlcmd_reset,
        $.sqlcmd_output,
        $.sqlcmd_connect,
        $.sqlcmd_xml,
        $.sqlcmd_exit,
        $.sqlcmd_quit,
        $.sqlcmd_list,
        $.sqlcmd_listvar,
        $.sqlcmd_ed,
        $.sqlcmd_shell,
      ),

    _implicit_execute_statement: ($) => alias($._implicit_execute_body, $.execute_statement),

    // SQL Server permits omission of EXEC only for the first statement in a batch.
    _implicit_execute_body: ($) =>
      prec.right(
        seq(
          field('procedure', $.object_reference),
          optional(alias($._exec_procedure_number, $.literal)),
          optional($._exec_arguments),
          optional(seq($.keyword_with, $.keyword_recompile)),
        ),
      ),

    // T-SQL batch separator. Not a T-SQL keyword at all — it's a command
    // recognized by client tools (sqlcmd, SSMS) that splits a script into
    // separate batches sent to the server one at a time. It takes an
    // optional repeat count (`GO 5`) and must otherwise stand alone.
    go_statement: ($) => seq($.keyword_go, optional(alias($._natural_number, $.literal))),

    // SQLCMD commands — `:setvar name value`, `:r path`, `:on error exit` —
    // are interpreted by the sqlcmd/SSMS client, never sent to the server,
    // the same standing as GO. sqlcmd matches command names
    // case-insensitively, so SSDT's `:SETVAR` and `:On Error` parse too (see
    // `sqlcmd_command` in grammar/helpers.js).
    //
    // sqlcmd requires whitespace or the end of the line after a command name,
    // so `:rfile.sql` and `:setvarX 1` are not commands. `_sqlcmd_boundary`
    // (an external, zero-width token) enforces that. A command that takes an
    // argument uses `_sqlcmd_argument` instead, which also requires the
    // argument on the same line: sqlcmd reads one line at a time, so a bare
    // `:out` must not take the next line as its file. `:!!` is the one command
    // sqlcmd lets run straight into its argument, and `:exit` may run straight
    // into its parenthesized query.
    //
    // sqlcmd also accepts `RESET`, `EXIT`, `QUIT`, `ED` and `ON ERROR` with no
    // leading colon. Those forms are not parsed: without the colon they are
    // indistinguishable from the start of a T-SQL statement.
    //
    //   :setvar DatabaseName "MyDatabase"
    // The value is an object reference rather than an identifier so a
    // schema-qualified name (`:setvar TableName sys.objects`) is one value.
    // The value is optional: `:setvar MyVar` with no value is sqlcmd's
    // documented way to remove a scripting variable.
    sqlcmd_setvar: ($) =>
      prec.right(
        seq(
          sqlcmd_command('setvar'),
          $._sqlcmd_argument,
          field('name', $.identifier),
          optional(field('value', choice($.object_reference, $.literal))),
        ),
      ),

    // :r path/to/script.sql — inlines another script file. The path can
    // contain characters (`.`, `/`, `\`) that are not valid identifier
    // characters, so it is a single raw token rather than composed from
    // identifiers, aliased to `identifier` since consumers need to see that
    // something is referenced here, not decompose the path.
    // A quoted path is taken whole. An unquoted path ends before a trailing
    // `-- comment`: it is words separated by spaces, where a hyphen may sit
    // anywhere (`Post-Deploy.sql`, `-init.sql`, `Seed - Copy.sql`) except
    // directly before another hyphen, so `--` is left for the comment token.
    sqlcmd_include: ($) =>
      seq(sqlcmd_command('r'), $._sqlcmd_argument, alias($._sqlcmd_path, $.identifier)),
    _sqlcmd_path: (_) =>
      /"[^"\r\n]*"|([^\s-]|-[^\s-])+([ \t]+(([^\s-]|-[^\s-])+|-[ \t]+([^\s-]|-[^\s-])+))*/,

    // :on error [ exit | ignore ] — what sqlcmd does when a batch fails. SSDT
    // and sqlpackage publish scripts open with `:on error exit`.
    sqlcmd_on_error: ($) =>
      seq(
        sqlcmd_command('on'),
        $._sqlcmd_argument,
        $.keyword_error,
        field('action', choice($.keyword_exit, $.keyword_ignore)),
      ),

    // :reset — clears sqlcmd's statement cache. It takes no argument. It has
    // its own token so that, by longest match, `:RESET` is not read as `:r`
    // including a file named `ESET`.
    sqlcmd_reset: ($) => seq(sqlcmd_command('reset'), $._sqlcmd_boundary),

    // :out and :error redirect query results and error messages to a file,
    // or to STDOUT or STDERR. The target is read the same way as an :r path.
    sqlcmd_output: ($) =>
      seq(
        choice(sqlcmd_command('out'), sqlcmd_command('error')),
        $._sqlcmd_argument,
        field('target', alias($._sqlcmd_path, $.identifier)),
      ),

    // :connect server[\instance] [-l timeout] [-U user [-P password]] — the
    // rest of the line is kept as one `sqlcmd_text` node, not decomposed.
    sqlcmd_connect: ($) =>
      seq(
        sqlcmd_command('connect'),
        $._sqlcmd_argument,
        field('arguments', alias($._sqlcmd_path, $.sqlcmd_text)),
      ),

    // :xml [ on | off ]
    sqlcmd_xml: ($) =>
      seq(
        sqlcmd_command('xml'),
        $._sqlcmd_argument,
        field('state', choice($.keyword_on, $.keyword_off)),
      ),

    // :exit, :exit() and :exit(query) — end the session, optionally returning
    // the query's first value as the exit code. The query may follow the
    // command name directly, so the boundary is needed only without it. A
    // parenthesized query on the line after a bare :exit is read as its
    // query; sqlcmd never runs that line, since :exit ends the session.
    sqlcmd_exit: ($) =>
      prec.right(
        seq(
          sqlcmd_command('exit'),
          choice($._sqlcmd_exit_query, seq($._sqlcmd_boundary, optional($._sqlcmd_exit_query))),
        ),
      ),
    _sqlcmd_exit_query: ($) => choice(field('query', $.subquery), seq('(', ')')),

    // :quit, :list, :listvar and :ed take no argument, like :reset.
    sqlcmd_quit: ($) => seq(sqlcmd_command('quit'), $._sqlcmd_boundary),
    sqlcmd_list: ($) => seq(sqlcmd_command('list'), $._sqlcmd_boundary),
    sqlcmd_listvar: ($) => seq(sqlcmd_command('listvar'), $._sqlcmd_boundary),
    sqlcmd_ed: ($) => seq(sqlcmd_command('ed'), $._sqlcmd_boundary),

    // :!! command — runs an operating-system command. sqlcmd lets the command
    // follow `:!!` with no space, and it ends before a `-- comment` like an
    // :r path does. The command may be empty; it is never read from the next
    // line.
    sqlcmd_shell: ($) =>
      seq(
        ':!!',
        choice(
          seq($._sqlcmd_inline, field('command', alias($._sqlcmd_path, $.sqlcmd_text))),
          $._sqlcmd_empty,
        ),
      ),

    comment: (_) => /--.*/,
    // The block comment (`marginalia`) is an external token: see src/scanner.c.

    ...keyword_rules,
    ...type_rules,
    ...column_list_rules,
    ...expression_rules,
    ...transaction_rules,
    ...statement_rules,
  },
});
