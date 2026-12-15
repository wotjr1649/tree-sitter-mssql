# Accepted gaps

## Current oracle status

The replay covers 11,798 sources and 23,596 session/case pairs. All 16,696
engine-accepted pairs pass tree-check. The [rejected-clean ledger](../oracle/data/rejected-clean.json)
contains 449 pairs (192 ON, 257 OFF): context 115, environment 294, version 36 and runner 4.
There are zero entries classified as `gap`. The #87 history records one incremental difference.

The four runner entries cover two sources in both sessions. The PARSEONLY guard excludes one
source, and the runner's GO splitter accounts for the other. The committed replay and ledger
define the status of the recorded oracle cases. The sections below record historical measurements
and follow-up checks, including gaps outside the recorded oracle.

## R20: historical rejected-but-clean ledger

The historical measurements below are superseded by `oracle/data/rejected-clean.json` for current status.
R20 closes 125 of its original 127 `gap` entries through tree-local constraints, without changing
any grammar, scanner, node kind, field or concrete tree. `gap-forms.jsonl` remeasures all 127 originals
and adjacent accepted/rejected forms at LocalDB 17.0.1000.7 compatibility levels 100-170;
`test/corpus/gap-forms.txt` pins representative trees, including trees whose rejection belongs to
the constraint layer. Empty CATCH, qualified user functions, documented contextual names and
engine-accepted option orders remain accepted.

The two original entries left at R20 were subsequently classified (neither is now a `gap`):

- `ddl-rest/commit-off` (`context`): declaring the transaction variable makes the identical COMMIT WITH clause
  accepted. Rejecting its shape would reject valid programs; resolving the variable needs batch context.
- `kit-routes/alt-tsql-V22-r018` (`environment`): VECTOR_SEARCH needs a preview-enabled engine/database to separate syntax
  from feature availability. The documented source alias is optional; no alias requirement is inferred.

Those final classifications record why the tree cannot decide the rejection: COMMIT requires batch
declarations, and VECTOR_SEARCH requires preview-enabled engine configuration. Other context/environment
observations are classified separately with their measured reason. The grammar still builds the same trees;
consumers needing the validation results must also use the constraint layer (ADR-0003).

## Under-acceptance and unmeasured syntax

A NUL character (U+0000) inside a string literal ends the token for tree-sitter, so
`SELECT 'a<NUL>b'` parses to an error tree. SQL Server accepts it (LocalDB 17.0.1000.7, level 170,
QUOTED_IDENTIFIER ON); a NUL between tokens is a separator for both (`metamorphic-whitespace`).
The case is not an oracle probe because the replay refuses an engine-accepted error tree.


The forms below pass LocalDB 17.0.1000.7 PARSEONLY at levels 100–170 with QUOTED_IDENTIFIER ON
and OFF (`TRY_CONVERT` from level 110) and still parse to an error tree. The replay refuses an
engine-accepted case with an error tree, so they are not oracle cases. Execution results are from
LocalDB against a temporary table; ScriptDOM is the 170 parser.

- A column name with an empty qualifier outside an INSERT column list (`INSERT #t (.id)` parses; see
  below). `UPDATE #t SET .id = 1` and `SELECT .p.id FROM #t AS p` fail with Msg 4104 (the multi-part
  identifier could not be bound) and ScriptDOM accepts them. `SELECT .id`, `SELECT ALL.id`,
  `SELECT DISTINCT.id`, `WHERE .id = 1`, `GROUP BY .id` and `ORDER BY .id` fail with Msg 4104,
  and ScriptDOM rejects them (46016). The column list of `OUTPUT … INTO s (.id)` takes the same dotted names
  and `INSERT t () VALUES (1)` takes an empty list (LocalDB 17.0.1000.7, levels 100–170, both sessions);
  both parse to an error tree, as do the plain column lists of `MERGE … INSERT`, table aliases and CTEs, which
  SQL Server rejects with Msg 10739, 102 and 321.
- A property or method on a literal: `SELECT NULL.id`, `SELECT 1 .id`, `SELECT 'a'.id`,
  `SELECT NULL.ToString()`. They fail with Msg 258 (cannot call methods on the type), and
  ScriptDOM accepts them.

The ISO synonyms `char varying`, `binary varying`, `nchar varying` and `national text`, and
CLR property reads after a call, method, `CAST`, parenthesized call or subquery
(`geometry::Point(1, 2, 0).STX`, `@g.STCentroid().STX`, `(geometry::Point(1, 2, 0)).STX`), parse
since 2.6.0. A property of a parenthesized column or variable, `(@g).STX`, keeps its earlier `field` tree. The
`batch-rules/type-*` and `batch-rules/property-*` probes record them with rejected neighbours.
Tree-check rejects a member of a search condition (`(1=1).STX`) and a member named by a variable
or an undelimited `$` pseudo-column after a call, variable or column (`geometry::Point(1, 2, 0).@p`,
`@g.@p`, `(@g).@p`, `@g.$node_id()`) with `gap-scalar-shape` (Msg 102). Graph pseudo-columns of
tables (`t.$node_id`, `$edge_id`) and bracketed members (`@g.[@p]`) stay valid.

### Over-acceptance resolved in 2.7.0

SQL Server rejects these at every level in both sessions. Tree-check accepted them before 2.7.0,
except a non-JSON `RETURNING` type in the JSON aggregates, which `expression-json-aggregate`
already rejected. The `batch-rules` probes in the last column record the rejected shapes and their
accepted neighbours, with LocalDB 17.0.1000.7 and ScriptDOM 170 verdicts in both sessions.

| Form | Msg | Rule | Probes |
| --- | ---: | --- | --- |
| A subquery anywhere in an `OUTPUT` list, including `EXISTS` and nested expressions | 10705 | `query-output-subquery` | `output-subquery-*` |
| A value list as a scalar: a select-list, argument, operand, `CAST`, `SET`, `DECLARE` or `RETURN` value, `GROUP BY (a, b)`, a `VALUES` row item, an `IN` item, a list inside a column list, or `CHANGETABLE(CHANGES t, (…))`. `GROUP BY ()`, `IN (…)`, `CHANGETABLE(VERSION …)`, `ROLLUP` and `CUBE` anywhere in `GROUP BY`, and the column-list argument of the full-text and semantic functions stay valid | 102, 4145 | `gap-scalar-shape` | `scalar-list-*` |
| `OPENJSON`, `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE` or `OPENXML` anywhere but a table source or DML target; schema-qualified user functions of those names stay valid | 195, 156, 102 | `gap-scalar-shape` | `scalar-rowset-*` |
| A member named by a variable after the first name part; a `$` member of a variable or parenthesized receiver, as a method name or inside a method chain (`$PARTITION.f(x)` stays valid); `geometry::$node_id` | 102 | `gap-scalar-shape`, `expression-static-reference` | `clr-member-*` |
| `PARSE` or `TRY_PARSE` to a type other than the integer, decimal, float, money and date/time types | 10761 | `query-parse-type` | `parse-target-*` |
| `FILESTREAM` on a column that is not `varbinary(max)`, or another `MAX` type with `SPARSE` (a bracketed type name has at most `schema.name` and only `MAX`), after `NULL`, `ROWGUIDCOL`, `DEFAULT` or a constraint, in a table type or table variable, or in `ALTER COLUMN … ADD` or `DROP` | 102, 117, 5508 | `column-filestream` | `column-filestream-*` |
| `RETURNING` a non-JSON type in `JSON_ARRAY` or `JSON_OBJECT`; `money`, `datetime`, binary or `json` in `JSON_VALUE`; any `RETURNING` in `JSON_QUERY` or another call | 102 | `expression-returning-type` | `json-returning-*` |

Tree-check also stops rejecting four forms SQL Server accepts:

- a bracketed `[json](n)` return type in the JSON aggregates;
- `JSON_VALUE(json, path ORDER BY … RETURNING type)`;
- `JSON_ARRAYAGG(x ORDER BY y RETURNING json) OVER (…)`;
- `FILESTREAM_ON` after a column `UNIQUE` or `PRIMARY KEY` constraint.

`JSON_ARRAYAGG` with `NULL ON NULL`, `RETURNING` and `OVER` stays rejected (Msg 156), as do the same
`JSON_VALUE` and `JSON_ARRAYAGG … OVER` forms without `RETURNING` (Msg 102 and 156).

### Over-acceptance resolved in 2.8.0

SQL Server rejects these at every level in both sessions, and tree-check accepted them before
2.8.0. The `batch-rules` probes in the last column record the rejected shapes and their accepted
neighbours, with LocalDB 17.0.1000.7 and ScriptDOM 170 verdicts in both sessions.

| Form | Msg | Rule | Probes |
| --- | ---: | --- | --- |
| A type argument out of range in any type position, including `CONVERT` and `TRY_CONVERT` targets and `xml(n)`: a length or one-number precision outside 1–8000, `MAX` on `char`, `nchar` or `binary`, fractional seconds above 7, two numbers with precision above 38 (8000 in column positions) or scale above precision, `decimal(max)` outside columns, a VECTOR dimension above 1998 (`float32`), a 12-digit or non-integer number, or a target with no, three or non-numeric arguments | 1001, 131, 156, 1002, 2717, 192, 183, 102 | `type-arguments` | `type-argument-*` |
| A multi-word type with a length or a third word (`national char varying(5)`, `double precision(5)`, `national text(5)`) or `xml(CONTENT schema.collection)` anywhere but the first argument of an unqualified `CONVERT` or `TRY_CONVERT` with two or three arguments | 156, 102 | `gap-call-shape` | `convert-targets/*-other-function`, `second-argument`, `schema-qualified-convert`, `distinct-target`, `xml-content-*` |
| An XML schema collection of three or four parts after `CONTENT` or `DOCUMENT` (`xml(CONTENT db.dbo.s)`, `db..s`) | 117 | `gap-name-parts` | `convert-targets/xml-*-three-part`, `four-part`, `empty-schema` |
| JSON argument shapes: `ALL` in `JSON_ARRAYAGG` with `RETURNING`, a NULL clause, `ORDER BY`, `DISTINCT` or `WITHIN GROUP`; `ALL` in `JSON_OBJECTAGG` or inside any of these arguments; `JSON_VALUE` with other than two plain arguments, `ARRAY WRAPPER`, `WITHIN GROUP (ORDER BY …)` or `OVER` without `RETURNING`; an empty `JSON_ARRAY` or `JSON_OBJECT` with `RETURNING` or a NULL clause; `WITHIN GROUP (GRAPH PATH)` on `JSON_ARRAYAGG` | 102, 156, 174, 4113, 10757 | `expression-json-arguments` | `json-*` |
| `SPARSE` twice, or once in a table type or returned table on a type without a number argument; `NOT FOR REPLICATION` anywhere but after `IDENTITY`, `CHECK` or a `REFERENCES` clause, and in table types, table variables and returned tables | 102 | `column-option` | `column-sparse-*`, `column-replication-*`, `column-option-review*` |

Delimited type names follow the engine's resolution: `[char ]`, `[decimal ]` and `[vector ]` resolve
with trailing spaces, `[character ]`, `[dec ]` and `[time ]` do not. VECTOR base-type names are not
judged: `float64` and `int` give Msg 195 in the default configuration and depend on preview
settings, like the `environment` entries of the rejected-clean ledger.

### Resolved in 2.9.0

The 2026-12-02 review of public T-SQL found these forms. The probes record them with their
rejected neighbours on LocalDB 17.0.1000.7 at levels 100–170 in both sessions.

| Form | Before | Now | Probes |
| --- | --- | --- | --- |
| `FROM ::fn_name(...)`, the pre-2005 call of a system table-valued function, in `FROM`, `JOIN` and `APPLY` | error tree | parses; `query-legacy-call` rejects a schema or delimited name, a column alias list, `FOR SYSTEM_TIME`, a table hint and `TABLESAMPLE` (Msg 102, 156, 319). A name that is not a system function (Msg 195) is `context` | `legacy-system-functions/*` |
| Extended Events attribute values in parentheses or negative: `ADD EVENT e (SET collect_statement = (1))`, `ADD TARGET t (SET max_file_size = (50))`, `source_type = -1` | error tree | parses; `event-session-value` rejects a name, `NULL`, `DEFAULT`, `ON`, a unit, money, an ODBC escape and a negative string or binary value (Msg 102, 156); the name, unit and `NULL` forms were clean before | `event-session-values/*` |
| `SET STATISTICS IO, TIME ON` and other lists of `IO`, `TIME`, `PROFILE` and `XML` | error tree | parses; `query-set-statistics` rejects another name, a delimited name, a missing `ON`/`OFF` and a list after any other option (Msg 195, 102); `SET STATISTICS FOO ON` and `SET STATISTICS [IO] ON` were clean before | `set-declare-native/statistics-*` |
| `DECLARE @v type [NOT] NULL [= value]` in a natively compiled procedure, function or trigger | error tree | parses; `query-declare-nullability` rejects it outside a natively compiled module (Msg 102) and `NOT NULL` without a value (Msg 10795) | `set-declare-native/declare-*` |
| A natively compiled inline table-valued function, `RETURNS TABLE WITH NATIVE_COMPILATION, SCHEMABINDING AS RETURN …` | `query-native-atomic` rejected it | clean | `set-declare-native/function-native-inline*` |
| Empty entries in the `WITH` list of `CREATE EXTERNAL DATA SOURCE` and `CREATE EXTERNAL FILE FORMAT`: `WITH (LOCATION = 'x',)`, `WITH (, TYPE = BLOB_STORAGE,, LOCATION = 'x')`, `WITH ()` | error tree | parses; other option lists keep rejecting a trailing comma | `external-empty-options/*` |
| `$nodeid`, `$fromid`, `$toid`, `$edgeid` (not graph pseudo-columns; Msg 126) | error tree | unchanged: SQL Server rejects them. `$node_id`, `$from_id` and `$to_id` parse | `graph-pseudo-column-names/*` |
| A function call, number, `NULL`, parentheses, `COLLATE`, `CASE`, a subquery or a member of a variable in `EXEC ( … )`; a second value without `AT`; an expression or parenthesized value passed with `AT` | clean | `exec-dynamic-string` rejects them (Msg 102, 156) | `exec-dynamic-sql/*` |
| Lower-case `n'…'` (`exec(n'select 1')`, `= n'a'`) | clean, read as a Unicode string | the lexer takes only `N` as the prefix; `n'abc'` is a name and a string, which SQL Server rejects where that shape cannot occur (Msg 102, 128, 156) and reads as a column alias in `SELECT n'abc'` | `exec-dynamic-sql/lowercase-n-*` |
| `EXEC ( … ) AT DATA_SOURCE` (a linked server named DATA_SOURCE), `EXEC ( … ) [AT server] WITH RESULT SETS …`, and `DEFAULT` passed with `AT` | error tree, or `gap-reserved-name` for `DEFAULT` | clean | `exec-dynamic-sql/at-*`, `exec-dynamic-sql/result-sets-*` |

SQL Server also skips empty entries in the `WITH` list of `CREATE EXTERNAL TABLE` and in a file
format's `FORMAT_OPTIONS (…)`; those still parse to an error tree.

### Resolved after 2.10.0

The forms below pass LocalDB 17.0.1000.7 PARSEONLY at levels 100–170 with QUOTED_IDENTIFIER ON and OFF.
The probes record them with their rejected neighbours.

| Form | Before | Now | Probes |
| --- | --- | --- | --- |
| A CLR property or method after `CASE`, a window call, an ODBC `{fn …}` escape, `TRIM`, `JSON_OBJECT`, `JSON_ARRAY` or `AI_GENERATE_EMBEDDINGS`: `CASE … END.STX`, `FIRST_VALUE(g) OVER (ORDER BY i).STAsText()`, `{fn UCASE('a')}.STX` | error tree | parses as `property_access` or `method_call` on the receiver node; `(@g).STX` keeps its `field` tree. `gap-scalar-shape` rejects a member named by a variable or an undelimited `$` name on these receivers (`CASE … END.@p`, `JSON_OBJECT().$node_id`; Msg 102). The `TRIM` and JSON receivers fail at execution with Msg 258, which PARSEONLY does not check | `clr-member-receivers/*` |
| `FILESTREAM_ON fg` after a table-level `UNIQUE` or `PRIMARY KEY` constraint, with or without `ON filegroup`, and after a column key in `ALTER TABLE … ADD`: `UNIQUE (x) ON [PRIMARY] FILESTREAM_ON fg`, `ADD x int PRIMARY KEY FILESTREAM_ON fg`; also in table variables and table types | error tree | parses; the keyword and the filegroup are two `identifier` children of the `constraint`, as after an inline `INDEX`. `ALTER TABLE t ADD x varbinary(max) FILESTREAM_ON fg` and `FILESTREAM_ON ps (x)` stay errors (Msg 102) | `key-constraint-filestream/*` |
| A column key constraint followed by `FILESTREAM_ON` and no filegroup, such as `CREATE TABLE t (x int UNIQUE FILESTREAM_ON, y int)` (Msg 102) | clean (a bare column flag) | error tree | `key-constraint-filestream/create-column-unique-trailing-comma` |
| A dotted name with empty parts in an INSERT column list: `INSERT t (.id)`, `(t.id)`, `(dbo.t.id)`, `(..id)`, `(db.dbo.t.id)`, `(.[id])`, `([a b].[c d])`, with any number of parts | error tree over the dot | parses; the `column` holds one `identifier` per part, as before for a plain name. `insert-column-name` rejects a variable or an undelimited `$` name after a dot (`t.@p`, `t.$node_id`; Msg 102); a name without a dot (`INSERT t ($node_id)`) and bracketed names stay valid. `MERGE … INSERT (.id)` stays an error (Msg 10739) | `insert-column-qualifier/*` |
| `SPARSE` and `FILESTREAM` in the typed `ALTER COLUMN` form, in either order, after `COLLATE` and before `ENCRYPTED WITH` and the nullability: `ALTER COLUMN x varbinary(max) FILESTREAM NOT NULL`, `… COLLATE … SPARSE FILESTREAM NULL`, `x int SPARSE` | error tree | parses; both words are `identifier` children of the `alter_table`. `column-filestream` applies the `CREATE TABLE` column rules: another type than `varbinary(max)` (or another `MAX` type with `SPARSE`) and `ENCRYPTED WITH` reject `FILESTREAM` (Msg 102, 5508). `NOT NULL FILESTREAM`, `NULL SPARSE`, a repeated word and `COLLATE` after them stay errors; `ALTER COLUMN … ADD` and `DROP FILESTREAM` keep their rejection | `alter-column-filestream/*` |
| An argument list on a built-in type name without one: `int(5)`, `json(8000)`, `real(53)`, `double precision(5)`, `bit(2, 1)`, in declarations, `CAST`, `PARSE`, columns, parameters, `RETURNS` and JSON `RETURNING` ([#99](https://github.com/wotjr1649/tree-sitter-mssql/issues/99), [#101](https://github.com/wotjr1649/tree-sitter-mssql/issues/101)) | error tree | parses; `type-arguments` applies the ranges of a bracketed type name: one number 1–8000 or `MAX`, two numbers with precision up to 38 (8000 in columns) and scale up to precision (Msg 1001, 131, 2717, 192, 183, 102) | `type-arguments/declare-*`, `column-*`, `returning-*` |
| `[max]` and, under QUOTED_IDENTIFIER ON, `"max"` as a type size, with trailing spaces (`[varchar]([max])`, `varchar("max ")`) ([#101](https://github.com/wotjr1649/tree-sitter-mssql/issues/101)) | error tree | parses; another delimited name is rejected (Msg 102), and under OFF `"max"` is a string (Msg 102) | `type-arguments/bracket-*`, `quoted-*` |
| Two numbers, an empty list or `MAX` with a number in an `xml` `CONVERT` target (`CONVERT(xml(2, 5), …)`) | clean | `type-arguments` rejects them (Msg 192, 2717, 102) | `type-arguments/convert-xml-*` |
| A multi-word type with a length or a third word as the first argument of `CONVERT` or `TRY_CONVERT`: `CONVERT(char varying(5), 1)`, `CONVERT(national char varying, 1)`, `CONVERT(national character(5), 1)`, `CONVERT(double precision(5), 1)`, `CONVERT(national text(5), 1)`, with comments between the words ([#95](https://github.com/wotjr1649/tree-sitter-mssql/issues/95)) | error tree | parses as the type node of a declaration; the other functions and positions are rejected (Msg 156, 102) | `convert-targets/*-varying*`, `national-*`, `double-precision-length`, `*-comment*` |
| `CONVERT(xml(CONTENT dbo.s), …)` and `DOCUMENT`, bracketed, quoted (ON) or with spaces and comments around the dot ([#101](https://github.com/wotjr1649/tree-sitter-mssql/issues/101)) | error tree | parses as `CONTENT` beside an `object_reference`, as in a declaration; three or four parts are rejected in every `xml` type position (Msg 117) | `convert-targets/xml-*` |
| `CONVERT(national text, 1)` | `gap-reserved-name` | valid, as `CONVERT(national char, 1)` already was | `convert-targets/national-text-bare` |
| A `PARSE` or `TRY_PARSE` culture other than a string literal: `USING "en-US"` under QUOTED_IDENTIFIER ON, a column, variable, `@@` variable, number, `NULL`, concatenation, call, subquery, `CASE` or `COLLATE` ([#99](https://github.com/wotjr1649/tree-sitter-mssql/issues/99)) | error tree | parses as the expression; an empty or two-value culture and `DEFAULT` keep an error tree (Msg 102, 156), and `query-cast-using` still rejects `USING` on `CAST` | `parse-culture/*` |
| `DECLARE @x int` followed by a parenthesized query on the next line | clean | error tree: the parenthesis opens the type's argument list, as it already did after `varchar`; SQL Server rejects it (Msg 156) | `type-arguments/declare-int-then-parenthesized-select` |

PARSEONLY also accepts a second number on the types that already take one argument
(`varchar(5, 2)`, `char`, `nchar`, `nvarchar`, `binary`, `varbinary`, `float`, `datetime2`,
`datetimeoffset`, `time` and `xml`); in a declaration or `CAST` these still parse to an error tree.
Adding the second argument to those ten rules costs about 180 parse states, so it is left out.

### Remaining after the 2.8.0 review

SQL Server accepts these and the grammar gives an error tree. Each has an issue with the engine,
execution and ScriptDOM evidence:


One `SPARSE` on a type with a number argument in a table type (`CREATE TYPE … AS TABLE (c varchar(40)
SPARSE)`) is accepted without a measurement.

The [WRITETEXT BULK probes](../oracle/data/probes/quoted-identifier.jsonl) record LocalDB 17.0.1000.7
at levels 100–170 with QUOTED_IDENTIFIER ON and OFF. The engine accepts BULK with a text pointer
and optional WITH LOG, with the data supplied through TDS. Inline data with BULK is rejected
(Msg 185). Plain WRITETEXT requires an inline data argument (Msg 186 when omitted).

R17 added ALTER MESSAGE TYPE, KILL STATS JOB and KILL QUERY NOTIFICATION SUBSCRIPTION.
The probes in [ddl-rest.jsonl](../oracle/data/probes/ddl-rest.jsonl) and the trees in
[ddl-rest.txt](../test/corpus/ddl-rest.txt) pin their supported forms.

For join hints, removed syntax, EXEC arguments and branch-local ORDER BY, see the
[fixture syntax notes](../test/fixtures/README.md#syntax-notes).

## Bare names and column options (#87)

Tree-check rejects bare reserved words in name positions such as multipart object names,
columns, constraints, aliases, and labels. Delimited names follow the session's
QUOTED_IDENTIFIER setting. The rule starts from Microsoft's [SQL Server reserved word list](https://learn.microsoft.com/en-us/sql/t-sql/language-elements/reserved-keywords-transact-sql)
and uses the engine's acceptance at any supported level. LocalDB accepts DISK, DUMP, LOAD,
PRECISION, and SECURITYAUDIT as names at every measured level. It also accepts TRY_CONVERT and
the three SEMANTIC table function names as names at level 100. Keyword aliases, built-ins such
as LEFT and RIGHT, and syntax words in clauses such as index options retain their existing
interpretation.

The bare-identifier arm of `_column_constraint` leaves stray words directly under
`column_definition`. Tree-check accepts FILESTREAM, SPARSE, and ROWGUIDCOL there, and
preserves the inline index's FILESTREAM_ON clause and filegroup. HIDDEN belongs to GENERATED
ALWAYS. The option forms are documented in [CREATE TABLE](https://learn.microsoft.com/en-us/sql/t-sql/statements/create-table-transact-sql).

The review probes cover multiword types in the first argument of CONVERT and TRY_CONVERT,
the INSERT, CURRENT_TIMESTAMP and DATABASE ODBC escapes, the nameless TIMESTAMP with NOT NULL,
and VARYING immediately after a CHAR or BINARY column type without a length.
The column probes also cover COLLATE after CHAR, CHARACTER, and BINARY VARYING, and
NOT NULL, NULL, DEFAULT, and named CHECK constraints after CHAR VARYING with or without COLLATE.

In `batch-rules/issue-87-step-5`, the fresh CST reads `ON` as the name in `REFERENCES dbo. ON`
and treats the next five words as column options. LocalDB returns Msg 156. Tree-check emits
`gap-reserved-name` for the name and `column-unknown-option` for each stray word. The
[edit history](../oracle/data/kit/batch-rules-edits.jsonl) records the incremental CST difference
at step 5, where tree-sitter 0.27.2 inserts a missing closing parenthesis and recovers with an
error node.

## Over-acceptance resolved in tree-check

Tree-check rejects these shapes in otherwise clean parse trees. The
[batch-rules probes](../oracle/data/probes/batch-rules.jsonl) record LocalDB 17.0.1000.7
PARSEONLY verdicts at levels 100–170 with QUOTED_IDENTIFIER ON and OFF. IDs below
have the `batch-rules/` prefix.

| Construct | Rejected cases | SQL Server verdict |
| --- | --- | --- |
| `CREATE` or `ALTER TRIGGER` with no statement or `EXTERNAL NAME` body | `create-trigger-no-body`, `alter-trigger-no-body`, `trigger-semicolon-only` | Msg 102 |
| `CREATE CERTIFICATE` with a bare or delimited `PROVIDER` source | `certificate-from-provider`, `certificate-from-bracketed-provider`, `certificate-from-bracketed-provider-assignment`, `certificate-from-quoted-provider-assignment` | Msg 102 |
| `CREATE CERTIFICATE` with a padded or quoted source, an unknown option, or a missing `=` | `certificate-from-padded-provider`, `certificate-from-bracketed-file`, `certificate-from-unknown-option`, `certificate-from-file-without-equals`, `certificate-from-binary-without-equals` | Msg 102 |
| `RETURNS TABLE (columns)` with an inline or block body | `create-function-table-columns-inline`, `create-function-table-columns-block`, `alter-function-table-columns-inline`, `alter-function-table-columns-block` | Msg 156 |
| `RETURNS TABLE` without columns with an `EXTERNAL NAME` or block body | `create-function-inline-table-external` (156), `create-function-inline-table-block` (102) | Msg 156, 102 |
| `RETURNS @r TABLE (columns)` with an `EXTERNAL NAME` or inline body | `alter-function-table-variable-external`, `create-or-alter-function-table-variable-external` (156), `create-function-table-variable-inline` (102) | Msg 156, 102 |
| A statement in the same batch after a CLR trigger or procedure | `clr-trigger-then-select`, `alter-clr-trigger-then-select`, `clr-proc-then-select`, `alter-clr-proc-then-select` | Msg 156 |
| A statement in the same batch after a CLR function | `clr-function-then-select`, `alter-clr-function-then-select` | Msg 156 |
| A scalar function with an inline `RETURN` query body | `scalar-function-inline-query`, `create-or-alter-scalar-function-inline-query` | Msg 102 |
| A standalone block before a CLR module in the same batch | `block-then-clr-function`, `block-then-clr-trigger`, `block-then-clr-proc` | Msg 111 |
| A standalone block after a CLR module in the same batch | `clr-trigger-then-block`, `alter-clr-proc-then-block`, `clr-function-then-block` | Msg 156 |

`create-procedure-no-body`, `create-trigger-select`, `alter-trigger-select`, `trigger-external-name`,
`certificate-from-file` and `asymmetric-key-from-provider` pass. The accepted TVF pairings are
`RETURN` followed by a query for inline `RETURNS TABLE`, a block for `RETURNS @r TABLE (columns)`,
and `EXTERNAL NAME` for `RETURNS TABLE (columns)`. Scalar functions accept a block or
`EXTERNAL NAME`. A `GO` separator lets a statement or block precede or follow a CLR module.
A T-SQL trigger can contain multiple statements, including blocks. Certificate import accepts
`ASSEMBLY`, `FILE =`, `EXECUTABLE FILE =` and `BINARY =`.

## FROM-less clauses: measured residual gaps

WHERE, GROUP BY and HAVING do not require FROM. SQL Server 2025 LocalDB 17.0.1000.7,
PARSEONLY at levels 100–170, accepts both error tests inherited from 1.0.0 `SELECT 1 WHERE 1=1;`
and `SELECT 1 GROUP BY 1;`. They are positive cases in
`test/corpus/select-fromless.txt` (ADR-0002 §9); the other existing error cases are unchanged.

The listed FROM-less forms produce clean raw trees. The dispositions below identify tree-check
rejections separately from the raw parser result.

| Cases | SQL Server verdict | Classification and disposition |
| --- | --- | --- |
| `count-empty`, `mut-02235`, `mut-02255` | Msg 174 on every committed engine/level | Rejected by the `builtin-arity` constraint (ADR-0003, ADR-0004) |
| `regex-79` | Msg 4145 on SQL Server 2017–2022 and 2025 levels 100–160; Msg 156 on both 2025 engines at level 170 | Rejected by the `scalar-predicate` constraint (a scalar function call as the WHERE condition) |
| `regex-80` | Msg 4145 on 2025; 195 on older engines | Rejected by the `scalar-predicate` constraint |
| `qi-on-contains-search`, `qi-on-freetext-search`, `qi-on-property`, `qi-on-language` | Msg 102 on every committed engine/level | Tree-check rejects these forms. `gap-fulltext-string` covers CONTAINS and FREETEXT search strings and the PROPERTY argument. `expression-fulltext-language` covers LANGUAGE. The matching `qi-off-*` controls set QUOTED_IDENTIFIER OFF in the source and pass. |
| `SELECT NOT 1 WHERE 1=1;` | LocalDB Msg 156 at levels 100–170 | Open gap. The FROM-less example and the corresponding FROM-bearing form both produce clean trees and pass tree-check. The historical LocalDB result refers to the FROM-less example. Neither form has a committed oracle case for this discrepancy. |
| `SELECT 1 WHERE CURRENT OF c;` | LocalDB Msg 102 at levels 100–170 | Open gap. The FROM-less SELECT and the corresponding FROM-bearing SELECT both produce clean trees and pass tree-check. The historical LocalDB result refers to the FROM-less example. Positioned UPDATE and DELETE have separate oracle coverage. |

R18 also recovers the later-UNION-branch INTO form:
`SELECT 1 UNION SELECT 2 INTO #r7 WHERE 2=2;` is accepted by LocalDB PARSEONLY at
levels 100–170 and now parses cleanly. The grammar-kit issue-128 report distinguishes this
from NOEXEC Msg 196; compile-time rejection is not a syntax verdict.

| Construct | LocalDB verdict and current tree-check rule | Evidence |
| --- | --- | --- |
| Blocks containing only empty statements, including the measured TRY body | Msg 102. `gap-statement-shape` requires a real statement in these bodies. | `semicolon/block-empty`, `semicolon/try-empty`; `test/corpus/semicolon.txt` |
| Consecutive bare ENABLE/DISABLE TRIGGER statements without a separator | Msg 102. `gap-statement-shape` rejects the chain. The semicolon-separated control passes. | `semicolon/trigger-chain`; `test/corpus/semicolon.txt` |
| `SELECT FROM;` with or without a leading semicolon | Msg 156. `gap-reserved-name` rejects FROM in the expression position. | `semicolon/invalid-leading-select`, `semicolon/control-select-from`; `test/corpus/semicolon.txt` |
| An empty BEGIN/END block followed by a CTE | Msg 156 and 102. Tree-check reports both `gap-statement-shape` and `cte-terminator`. | `semicolon/cte-after-empty-block`; `test/corpus/semicolon.txt` |

## Table hints: constraints on clean raw trees

The table-hint probes (`oracle/data/probes/table-hints.jsonl`, 165 cases) were measured with LocalDB
17.0.1000.7, PARSEONLY at levels 100–170. INDEX takes a name or a 0..2147483647 integer;
FORCESEEK also takes a non-empty column list. Their numbers allow up to 11 digits (leading zeros
included); SPATIAL_WINDOW_MAX_CELLS allows up to 128 digits, still bounded by 2147483647. WITH
accepts comma, space and mixed separators; TABLE HINT in OPTION requires commas and may omit its
inner hint list.

The `table-hint` constraint checks the names, conflicts, FORCESEEK arguments and DML-target
restrictions measured in `oracle/data/probes/hint-rules.jsonl`. The following engine-rejected
cases still have clean raw trees.

| Oracle cases | LocalDB verdict | Disposition |
| --- | --- | --- |
| `table-hints/bare-index`, `table-hints/bare-index-alone` | 1018 | `gap-option-shape` rejects INDEX without WITH in the measured post-alias forms. |
| `table-hints/maxdop-32768`, `table-hints/maxdop-2147483647` | 304 | `gap-option-shape` enforces the MAXDOP bound of 0–32767. |
| `table-hints/maxdop-2147483648`, `table-hints/maxdop-1e0`, `table-hints/maxdop-0x1` | 102 | `gap-option-shape` rejects out-of-range, exponential and hexadecimal MAXDOP values. The recorded SQL Server 2017–2022 runs report Msg 1080 for `maxdop-2147483648`. |
| `hint-rules/merge-source-nolock`, `hint-rules/merge-source-index` | 156 | `gap-option-shape` rejects the measured MERGE source hints before the source alias. |

## Table and index DDL: R10 measurements and current checks

At R10, LocalDB 17.0.1000.7 at levels 100–170 accepted 90 probes in
`oracle/data/probes/ddl-table.jsonl`. All 90 produced clean trees. Ten rejected probes and
five route rejections also produced clean raw trees at that round. The table records their
dispositions.

| Cases | Engine error | Disposition |
| --- | --- | --- |
| `ddl-table/column-online-on`, `drop-constraint-online`; routes `alt-tsql-V22-r004`, `alt-tsql-B03-r118`, `r165`, `r166` | 1712; resumable routes also 11905 | Express edition does not support ONLINE/resumable operations. Environment-dependent, outside the grammar. |
| `ddl-table/index-resume` (already clean before this change) | 11905 | Same edition limit. |
| `ddl-table/system-versioning-year` | 13539 | `gap-name-parts` rejects the measured three-part HISTORY_TABLE name. |
| `ddl-table/index-partition-range`, `index-partition-reverse` | 10737 | `gap-option-shape` rejects these DATA_COMPRESSION clauses without REBUILD PARTITION=ALL. The accepted XML_COMPRESSION control is `alt-tsql-B03-r111`. |
| `ddl-table/index-wrong-partition-option` | 156 | `gap-option-shape` rejects ON PARTITIONS on the measured MAXDOP option. |
| `ddl-table/xml-null-schema` | 156 | `gap-name-parts` rejects the unquoted NULL schema-collection name. |
| `ddl-table/plain-keyword-names` (already clean) | 156 | `gap-reserved-name` rejects the measured unquoted reserved names. |
| `ddl-table/create-duplicate-online` (already clean) | 102 | `gap-option-shape` rejects duplicate SYSTEM_VERSIONING options. |
| `kit-routes/alt-tsql-B04-r040` | 35310 | `gap-option-shape` rejects columnstore indexes on table variables and table types in the measured route. |

The selective XML index reference documents a trailing WITH option list, but LocalDB rejects
`FOR (ADD p='/x') WITH (PAD_INDEX=ON)`, the MAXDOP and DROP_EXISTING controls, and route
`alt-tsql-B03-r120` with 319 at every measured level. They stay errors. Conversely, XQUERY
without a type is accepted when followed by MAXLENGTH or SINGLETON, but bare AS XQUERY is
102. Each is pinned in the new corpus. This follows engine evidence, not the broader diagram:
[ALTER INDEX (Selective XML Indexes)](https://learn.microsoft.com/en-us/sql/t-sql/statements/alter-index-selective-xml-indexes?view=sql-server-ver17).

At R10, the new probes were measured on LocalDB 2025, and the existing verdicts from other
engines were replayed. The complete oracle still had 309 engine-accepted errors outside the
R10 defect family at that round.

## EXTERNAL/FULLTEXT/ENDPOINT probes (R12)

The 184 cases in `oracle/data/probes/ddl-external.jsonl` were measured on LocalDB 17.0.1000.7,
compatibility levels 100–170. Tree-check applies the option-set rules of ADR-0003; the raw
corpus trees in `test/corpus/ddl-external.txt` also pin the structural trees of constraint
negatives, whose case titles name the constraint. Full-Text component error 7609 and endpoint
edition error 7878 are contextual and do not make valid structure a tree error.

| Construct | Disposition | Oracle case |
| --- | --- | --- |
| `DROP EVENT NOTIFICATION ... ON SERVER/DATABASE` after a valid `DROP EXTERNAL TABLE` | R12 recovered the external drop. R17 added DROP EVENT NOTIFICATION, and the complete case now passes tree-check. | `kit-routes/alt-tsql-B03-r308` |
| `ALTER EXTERNAL DATA SOURCE ... RESOURCE_MANAGER_LOCATION = ...` for Hadoop | The raw tree retains the documented Hadoop form. Tree-check rejects the measured case with `gap-option-shape`, matching Msg 102 on every committed engine and level. | `kit-routes/alt-tsql-B03-r095` |

## Recording a newly measured case

Add an oracle case and its engine verdict, and pin the tree or checker behaviour in the relevant
test. Update the replay baseline for a verified change and classify engine-rejected cases that
remain clean in `oracle/data/rejected-clean.json`. Record a reproduction and any measurement
limits for cases outside the committed oracle.

## Database and server DDL (R11)

Measured with SQL Server 2025 LocalDB 17.0.1000.7, PARSEONLY at levels 100–170.
The 259 cases in `oracle/data/probes/ddl-database.jsonl` are pinned in `test/corpus/ddl-database.txt`.
LocalDB accepted 148 probes. Four LocalDB-rejected probes still pass tree-check because of catalog,
permissions or edition limits. The table also records three groups of kit routes.

| Cases | Verdict | Disposition |
| --- | --- | --- |
| `ddl-database/security-ddl/positive-009` | 15151 | The audit target object is absent or inaccessible; catalog/permissions are outside the grammar. |
| `ddl-database/server/positive-014/015/016` | 534 | MEMORY_OPTIMIZED options are unavailable in this Express edition. The union grammar retains their syntax. |
| `kit-routes/alt-tsql-B03-r031/r034` | 35246 | SQL Server cannot validate the named instance because an engine DLL is unavailable. The replica syntax is retained. |
| `kit-routes/alt-tsql-B03-r160` | 534 | The same MEMORY_OPTIMIZED edition restriction. |

Tree-check rejects `kit-routes/alt-tsql-B03-r040` with `distributed-availability-option`. The raw
tree accepts LISTENER in the distributed group, and LocalDB returns Msg 155. The LISTENER_URL
control passes.
HARDWARE_OFFLOAD ON/OFF and = ON/OFF are rejected by this LocalDB and remain errors despite the syntax reference.

The constraint layer covers the measured file-specification requirements/duplicates, replica requirements,
AG SET/MODIFY single-change rules, nested database option duplicates, QUERY_CAPTURE_POLICY keys/units,
BPE option order and values, audit clause duplicates and encryption ALGORITHM. R11 left distributed-group
required options, other option value bounds and additional engine-accepted errors for later rounds.

## Query forms deferred at R13

The cases in `oracle/data/probes/query-forms.jsonl` and `test/corpus/query-forms.txt` were measured
with LocalDB 17.0.1000.7 PARSEONLY at levels 100–170. They were tree errors at R13 and now pass
tree-check after R17 and R18. The owner approved going over the +10% per-change limit for
PR #33, which increased `parser.c` size by 10.32%.

| Positive probe IDs (query-forms/ prefix omitted) | Form deferred at R13 |
| --- | --- |
| open-like-escape | LIKE ... ESCAPE |
| open-json-arrayagg, open-json-objectagg | JSON aggregates with ORDER BY, NULL handling and key:value |
| open-graph-columns, open-graph-path | Graph pseudo-columns, FOR PATH and recursive MATCH patterns |
| open-kill-query | KILL QUERY NOTIFICATION/SUBSCRIPTION (also KILL STATS JOB in kit routes) |
| open-stats-partitions | UPDATE STATISTICS ... RESAMPLE ON PARTITIONS |
| open-implicit-exec | Implicit procedure invocation at the start of a batch |
| open-signature | ADD [COUNTER] SIGNATURE |
| select-all-top | Explicit ALL before TOP (plain SELECT ALL keeps the existing quantified-expression tree) |
| select-into-later-branch | Existing later-UNION-branch INTO restriction; PARSEONLY accepts it |

BACKUP/RESTORE, R11 server/database DDL and R12 EXTERNAL/FULLTEXT/ENDPOINT statement bodies are outside
this patch. The shared column-default precedence changes only the scalar/NOT NULL boundary; table DDL
corpus, existing tree shapes and its constraint rules remain gates.

## Expression forms (R15)

Recovered forms: language, static, comparison, set, provider. Engine evidence: `oracle/data/probes/expr-forms.jsonl`,
LocalDB 17.0.1000.7 PARSEONLY, compatibility levels 100–170. The term/field/alias structure
of existing LANGUAGE string arguments is retained. No existing clean tree changes.

Spaced comparisons retain the joined operator kinds. The external scanner consumes the complete
operator including whitespace and nested/line comments; comments inside it are not separate nodes.
The comparison-word and scalar-comparison probes retain the existing boolean/scalar contextual gap.

`expr-forms/set/intoLast` was deferred at R15 and is recovered by R18.
Nested set operands recover on both sides; operand-local trailing clauses are constraint violations.

Undeclared variables (Msg 137) in the probes remain contextual; syntax is accepted.
LIKE ESCAPE and JSON aggregates remain outside this change.

## Remaining routes (R17)

R17 recovers all 119 remaining engine-accepted kit routes in scope, including the six R13 open query forms listed above. Positivity merges every committed engine and compatibility level. At R17, LIKE ESCAPE (B01-r006) and JSON aggregates (V22-r014) were excluded; R18 recovers both. Evidence: oracle/data/probes/ddl-rest.jsonl and LocalDB 17.0.1000.7 levels 100–170; the committed Linux verdicts identify edition-limited positive routes.

At R17, 328 of the 533 neighbour probes were LocalDB positives and passed tree-check. The two
permission-name negatives produced clean trees at R17 and are now rejected by
`gap-statement-shape`. The undeclared-variable cases `routes-implicit-exec-args`, `commit-off` and
`issue151-implicit-local` remain classified as context.

Closing probes reject scalar XE source parentheses, database/server-qualified DROP SEQUENCE names,
measured CONNECT ON AVAILABILITY GROUP combinations, and quoted multiword class qualifiers. At
R17, the `graph_match.sql` fixture was corrected to use grouped SHORTEST_PATH and OR of complete
MATCH predicates. LocalDB returned Msg 102 for the original and shortest-path-only correction and
accepted the final fixture at every measured level. Original fixture bytes remain in the
tree-preservation snapshot inputs.

PARSEONLY accepts PRIORITY_LEVEL = 11, several spatial grid/bounding-box forms, and an application role without PASSWORD; no guessed restrictions are added. Event-session clause reordering beyond the fixed ADD/DROP sequence remains a pre-existing gap. Later set-operation INTO was deferred at R17 and is recovered by R18.


## Final engine-accepted forms (R18)

All seven deferred engine-positive LIKE ESCAPE, JSON aggregate and later set-branch INTO cases
are clean. LocalDB 17.0.1000.7, levels 100-170, `last-forms/*` probes and the committed verdicts
verify arguments, suffix ordering, nested forms and invalid neighbours. Every existing clean
raw tree is preserved; ESCAPE adds an existing binary_expression with the LIKE predicate on
its left and the escape expression on its right. JSON pairs and clauses reuse existing nodes.

PARSEONLY accepts INTO on any set branch, including several branches in one set operation.
Do not impose a single-INTO limit. Subquery/CTE, INSERT-source and view-body INTO are rejected
by `query-select-into-scope`. JSON_ARRAYAGG supports ORDER BY, NULL handling, RETURNING json
and windows subject to the measured combinations; JSON_OBJECTAGG takes one key:value pair,
no argument ORDER BY or DISTINCT, and permits NULL handling, RETURNING json and windows.
Bare JSON_ARRAYAGG(DISTINCT x) and WITHIN GROUP are accepted by PARSEONLY, so they remain allowed.

Tree-check rejects the five measured ESCAPE operand negatives with `expression-like-escape`:
`escape-boolean`, `escape-and_operand`, `escape-is-null`, `escape-in` and
`escape-operand-comparison-group`. It rejects `escape-keyword-column` and `escape-alias` with
`gap-reserved-name`. These cases still have clean raw trees. Quoted `[escape]` passes.
No name, type or boolean/scalar resolution is inferred from a syntax tree.
