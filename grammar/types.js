import { wrapped_in_parenthesis } from './helpers.js';

// SQL Server's data types. Anything not listed here — a user-defined type,
// `sysname`, or a type written in brackets the way SSMS scripts it
// (`[nvarchar](max)`) — is a `custom_type`: an object reference with an
// optional parameter list.

// The built-in type names that take an argument list.
const type_keywords = ($) => [
  $.keyword_bit,
  $.keyword_tinyint,
  $.keyword_smallint,
  $.keyword_int,
  $.keyword_bigint,
  $.keyword_money,
  $.keyword_smallmoney,
  $.keyword_text,
  $.keyword_ntext,
  $.keyword_image,
  $.keyword_date,
  $.keyword_datetime,
  $.keyword_smalldatetime,
  $.keyword_timestamp,
  $.keyword_rowversion,
  $.keyword_uniqueidentifier,
  $.keyword_json,
  $.keyword_sql_variant,
  $.keyword_hierarchyid,
  $.keyword_geometry,
  $.keyword_geography,
];

export default {
  _type: ($) => choice(...type_keywords($), $._keyword_type, $._other_type),

  _other_type: ($) =>
    prec.left(
      choice(
        $.decimal,
        $.numeric,
        $.float,
        $.double,

        $.char,
        $.varchar,
        $.nchar,
        $.nvarchar,

        $.binary,
        $.varbinary,

        $.datetime2,
        $.datetimeoffset,
        $.time,

        $._xml_type,

        $.custom_type,
      ),
    ),

  // SQL Server's parser takes an argument list after every built-in type name: `int(5)`,
  // `json(max)`, `bit(2, 1)` (batch-rules/type-argument-*). The arguments stay beside the keyword,
  // as xml(n)'s do, so a bare type keeps its tree; tree-check `type-arguments` rejects the ranges
  // the engine rejects while parsing.
  // A bare keyword is an alternative of the inline `_type`, so it reduces straight into its parent,
  // as before the arguments existed; only a keyword with arguments makes a hidden `_keyword_type`.
  // As one `seq(keyword, optional(arguments))` the state after the keyword also shifts `(`, so
  // tree-sitter kept a hidden node for every bare type.
  _keyword_type: ($) =>
    prec.right(1, seq(choice(...type_keywords($)), $._type_arguments_open, ')')),

  // `(size[, scale]` without its `)`, which each user adds: the states inside the list are then
  // shared by every type position and only the last two depend on what follows the type.
  _type_arguments_open: ($) =>
    seq('(', $._type_size, optional(seq(',', alias($._natural_number, $.literal)))),

  // A length, precision or MAX. A delimited name is accepted too: SQL Server reads `[max]` and,
  // under QUOTED_IDENTIFIER ON, `"max"` (trailing spaces allowed) as MAX. tree-check rejects any
  // other name, and its OFF projection turns `"max"` into a string, which SQL Server rejects.
  _type_size: ($) =>
    choice(
      alias($._natural_number, $.literal),
      $.keyword_max,
      alias(choice($._bracketed_identifier, $._double_quote_string), $.identifier),
    ),

  // Typed XML keeps the bare XML token's tree; SQL Server also accepts xml(12).
  _xml_type: ($) =>
    prec.right(
      seq(
        $.keyword_xml,
        optional(
          wrapped_in_parenthesis(
            choice(
              seq(optional(choice($.keyword_content, $.keyword_document)), $.object_reference),
              alias($._natural_number, $.literal),
            ),
          ),
        ),
      ),
    ),

  // A user-defined or bracket-quoted type, with the parameter list SSMS
  // writes after a bracketed built-in: `[nvarchar](max)`, `[decimal](18, 4)`.
  // The second parameter may also name a base type — `VECTOR(3, float16)`
  // (2025) — which lexes as an identifier.
  custom_type: ($) =>
    prec.right(
      seq(
        $.object_reference,
        optional(
          wrapped_in_parenthesis(
            seq(
              field('size', $._type_size),
              optional(
                seq(
                  ',',
                  choice(
                    field('scale', alias($._natural_number, $.literal)),
                    field('base_type', $.identifier),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),

  decimal: ($) => parametric_type($, $.keyword_decimal, ['precision', 'scale']),
  numeric: ($) => parametric_type($, $.keyword_numeric, ['precision', 'scale']),
  float: ($) => parametric_type($, $.keyword_float, ['precision']),
  double: ($) =>
    prec.right(
      1,
      seq(
        choice(seq($.keyword_double, $.keyword_precision), $.keyword_real),
        optional(seq($._type_arguments_open, ')')),
      ),
    ),

  char: ($) => parametric_type($, $.keyword_char),
  varchar: ($) => parametric_type($, $.keyword_varchar),
  nchar: ($) =>
    parametric_type($, choice($.keyword_nchar, seq($.keyword_national, $.keyword_char))),
  nvarchar: ($) =>
    parametric_type(
      $,
      choice(
        $.keyword_nvarchar,
        seq($.keyword_nchar, $.keyword_varying),
        seq($.keyword_national, $.keyword_char, $.keyword_varying),
      ),
    ),

  binary: ($) => parametric_type($, $.keyword_binary),
  varbinary: ($) => parametric_type($, $.keyword_varbinary),

  datetime2: ($) => parametric_type($, $.keyword_datetime2),
  datetimeoffset: ($) => parametric_type($, $.keyword_datetimeoffset),
  time: ($) => parametric_type($, $.keyword_time),
};

// A type keyword with an optional parameter list. Every parameter accepts
// `max` as well as a number, because T-SQL spells the unbounded size of
// varchar/nvarchar/varbinary as `(max)`; tree-check rejects the MAX uses and
// ranges SQL Server rejects while parsing (`type-arguments`).
function parametric_type($, type, params = ['size']) {
  return prec.right(
    1,
    choice(
      type,
      seq(
        type,
        wrapped_in_parenthesis(
          seq(
            field(params[0], $._type_size),
            ...params
              .slice(1)
              .map((p) => optional(seq(',', field(p, alias($._natural_number, $.literal))))),
          ),
        ),
      ),
    ),
  );
}
