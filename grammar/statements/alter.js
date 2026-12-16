import { comma_list, paren_list, wrapped_in_parenthesis } from '../helpers.js';
import { event_session_body } from './create.js';

export default {
  _alter_statement: ($) =>
    choice(
      $.alter_table,
      $.alter_external_data_source,
      $.alter_external_model,
      $.alter_external_language,
      $.alter_external_library,
      $.alter_external_resource_pool,
      $.alter_endpoint,
      $.alter_fulltext_stoplist,
      $.alter_view,
      $.alter_index,
      $.alter_database,
      $.alter_database_encryption_key,
      $.alter_database_audit_specification,
      $.alter_server_audit_specification,
      $.alter_server_configuration,
      $.alter_availability_group,
      $.alter_schema,
      $.alter_role,
      $.alter_user,
      $.alter_login,
      $.alter_sequence,
      $.alter_authorization,
      $.alter_procedure,
      $.alter_function,
      $.alter_trigger,
      $.alter_server_audit,
      $.alter_event_session,
      $.alter_master_key,
      $.alter_certificate,
      $.alter_symmetric_key,
      $.alter_asymmetric_key,
      $.alter_column_encryption_key,
      $.alter_security_policy,
      $.alter_xml_schema_collection,
      $.alter_queue,
      $.alter_assembly,
      $.alter_fulltext_catalog,
      $.alter_fulltext_index,
      $.alter_partition_function,
      $.alter_partition_scheme,
      $.alter_route,
      $.alter_application_role,
      $.alter_credential,
      $.alter_broker_priority,
      $.alter_message_type,
      $.alter_service,
      $.alter_remote_service_binding,
      $.alter_resource_governor,
      $.alter_resource_pool,
      $.alter_workload_group,
      $.alter_search_property_list,
      $.alter_service_master_key,
      $.alter_cryptographic_provider,
    ),

  alter_cryptographic_provider: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_cryptographic,
      $.keyword_provider,
      $.identifier,
      choice(
        $.keyword_enable,
        $.keyword_disable,
        $.with_clause,
        seq($.keyword_from, $.keyword_file, '=', $.literal),
      ),
    ),

  // ALTER XML SCHEMA COLLECTION name ADD expression
  alter_xml_schema_collection: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_xml,
      $.keyword_schema,
      $.keyword_collection,
      field('name', $.object_reference),
      $.keyword_add,
      $._expression,
    ),

  // ALTER TABLE name
  //     [WITH { CHECK | NOCHECK }] ADD { column | constraint } [, ...]
  //   | DROP { [CONSTRAINT] [IF EXISTS] name [, ...] | COLUMN [IF EXISTS] name [, ...] }
  //   | ALTER COLUMN name { type [COLLATE name] [NULL | NOT NULL] | ADD/DROP flag }
  //   | { CHECK | NOCHECK } CONSTRAINT { ALL | name [, ...] }
  //   | { ENABLE | DISABLE } TRIGGER { ALL | name [, ...] }
  //   | SET ( option [, ...] )
  //   | REBUILD [WITH (options)]
  //   | SWITCH [PARTITION expr] TO table [PARTITION expr]
  alter_table: ($) =>
    prec.right(
      seq(
        $.keyword_alter,
        $.keyword_table,
        $.object_reference,
        choice(
          seq(
            optional(seq($.keyword_with, choice($.keyword_check, $.keyword_nocheck))),
            $.keyword_add,
            comma_list(
              choice(
                $.column_definition,
                $.constraint,
                $.period_for_system_time,
                alias($._alter_add_index, $.constraint),
              ),
              true,
            ),
          ),
          seq($.keyword_drop, comma_list($._table_drop_item, true)),
          seq(
            $.keyword_alter,
            $.keyword_column,
            field('name', $.identifier),
            choice(
              seq(
                field('type', $._type),
                optional(seq($.keyword_collate, $.identifier)),
                optional($._alter_column_storage),
                optional($.encrypted_with),
                optional(choice($.keyword_null, $._not_null)),
                optional($.with_options),
              ),
              // ADD MASKED WITH (...) / DROP MASKED applies or removes Dynamic
              // Data Masking on an existing column — the form maintenance
              // scripts emit, since a mask is normally added after the table
              // already exists. Checked ahead of the bare-identifier flag
              // alternative below, which still covers ADD/DROP ROWGUIDCOL etc.
              seq($.keyword_add, $.masked_with),
              seq($.keyword_drop, $.keyword_masked),
              seq(
                choice($.keyword_add, $.keyword_drop),
                choice($.identifier, $.keyword_persisted, $._not_for_replication),
              ),
            ),
          ),
          seq(
            optional(seq($.keyword_with, choice($.keyword_check, $.keyword_nocheck))),
            choice($.keyword_check, $.keyword_nocheck),
            $.keyword_constraint,
            choice($.keyword_all, comma_list($.identifier, true)),
          ),
          seq(
            choice($.keyword_enable, $.keyword_disable),
            $.keyword_trigger,
            choice($.keyword_all, comma_list($.identifier, true)),
          ),
          seq($.keyword_enable, $.keyword_change_tracking, optional($.with_options)),
          seq($.keyword_disable, $.keyword_change_tracking),
          seq(choice($.keyword_enable, $.keyword_disable), $.keyword_filetable_namespace),
          seq(
            $.keyword_alter,
            $.keyword_index,
            $.identifier,
            $.keyword_rebuild,
            optional($.with_options),
          ),
          seq($.keyword_set, paren_list($.option, true)),
          seq($.keyword_rebuild, optional($._rebuild_partition), optional($.with_options)),
          seq(
            $.keyword_switch,
            optional(seq($.keyword_partition, field('from_partition', $._expression))),
            $.keyword_to,
            field('target', $.object_reference),
            optional(seq($.keyword_partition, field('to_partition', $._expression))),
            optional($.with_options),
          ),
        ),
      ),
    ),

  _table_drop_item: ($) =>
    prec.right(
      choice(
        seq($.keyword_column, optional($._if_exists), $.identifier),
        seq($.keyword_index, $.identifier),
        $._period_phrase,
        seq(
          optional($.keyword_constraint),
          optional($._if_exists),
          $.identifier,
          optional($.with_options),
        ),
      ),
    ),

  // SPARSE and FILESTREAM in either order, each once, before ENCRYPTED WITH and the nullability.
  _alter_column_storage: ($) =>
    choice(
      seq(
        alias($.keyword_sparse, $.identifier),
        optional(alias($.keyword_filestream, $.identifier)),
      ),
      seq(
        alias($.keyword_filestream, $.identifier),
        optional(alias($.keyword_sparse, $.identifier)),
      ),
    ),

  _alter_add_index: ($) =>
    prec.right(
      seq(
        $.keyword_index,
        field('name', $.identifier),
        $._constraint_index_kind,
        optional($.with_options),
      ),
    ),

  _rebuild_partition: ($) =>
    seq(
      $.keyword_partition,
      '=',
      choice($.keyword_all, $.literal, alias($._signed_literal, $.unary_expression)),
    ),

  // ALTER INDEX { name | ALL } ON table { REBUILD [WITH (options)] | REORGANIZE [WITH (options)]
  //   | DISABLE | SET (options) | RESUME [WITH (options)] | PAUSE | ABORT }
  // RESUME/PAUSE/ABORT (2017) control a resumable online rebuild already in
  // progress; RESUME's own WITH (MAX_DURATION = n MINUTES, ...) reuses the
  // same option-list machinery REBUILD's does.
  alter_index: ($) =>
    prec.right(
      seq(
        $.keyword_alter,
        $.keyword_index,
        choice($.keyword_all, field('name', $.identifier)),
        $.keyword_on,
        $.object_reference,
        choice(
          seq($.keyword_rebuild, optional($._rebuild_partition), optional($.with_options)),
          seq($.keyword_reorganize, optional($._rebuild_partition), optional($.with_options)),
          $.keyword_disable,
          seq($.keyword_set, paren_list($.option, true)),
          seq($.keyword_resume, optional($.with_options)),
          $.keyword_pause,
          $.keyword_abort,
          seq(
            optional(seq($.keyword_with, $.xmlnamespaces)),
            $.keyword_for,
            paren_list(
              choice(seq($.keyword_add, $.selective_xml_path), seq($.keyword_remove, $.identifier)),
              true,
            ),
          ),
        ),
      ),
    ),

  selective_xml_path: ($) =>
    seq(
      field('name', $.identifier),
      '=',
      $.literal,
      optional(
        choice(
          seq(
            $.keyword_as,
            $.keyword_xquery,
            choice(
              seq($.literal, optional($._xml_path_length), optional($.keyword_singleton)),
              seq($._xml_path_length, optional($.keyword_singleton)),
              $.keyword_singleton,
            ),
          ),
          seq($.keyword_as, $.keyword_sql, $._type, optional($.keyword_singleton)),
        ),
      ),
    ),

  _xml_path_length: ($) => seq($.keyword_maxlength, wrapped_in_parenthesis($.literal)),

  // ALTER DATABASE name { SET option [, ...] [WITH termination] | MODIFY NAME = name | COLLATE name }
  // Options are identifiers with an optional value: RECOVERY SIMPLE,
  // READ_ONLY, AUTO_UPDATE_STATISTICS ON, COMPATIBILITY_LEVEL = 150.
  // ALTER DATABASE SCOPED CONFIGURATION [FOR SECONDARY] SET option is its
  // own top-level alternative, distinct from `ALTER DATABASE <name>` —
  // there is no database name in this form, so folding it into the same
  // shape previously mis-captured SCOPED as the name and CONFIGURATION as
  // an unexplained second identifier.
  //
  // _database_name keeps keyword-shaped names distinct from SCOPED CONFIGURATION.
  alter_database: ($) =>
    prec.right(
      choice(
        seq(
          $.keyword_alter,
          $.keyword_database,
          field('name', $._database_name),
          choice(
            seq(
              $.keyword_set,
              comma_list(
                choice(
                  alias($.database_mirroring_option, $.option),
                  alias($.database_clear_option, $.option),
                  alias($.database_option, $.option),
                ),
                true,
              ),
              // ROLLBACK IMMEDIATE | ROLLBACK AFTER <n> [SECONDS] — IMMEDIATE is
              // a bare identifier here (not a reserved word elsewhere in this
              // position), matching how it was already handled before AFTER
              // was added. SECONDS is a real keyword rather than a bare
              // optional identifier: SQL Server's own syntax treats it as the
              // literal trailing word, and leaving it as an optional bare
              // identifier would let it swallow a following statement's label
              // (`ROLLBACK AFTER 60 mylabel: ...`) the same way `keyword_bulk`
              // documents for TRUNCATE — anchoring it on a real keyword removes
              // that ambiguity, since `mylabel` no longer matches.
              optional(
                seq(
                  $.keyword_with,
                  choice(
                    seq(
                      $.keyword_rollback,
                      choice(
                        $.identifier,
                        seq(
                          $.keyword_after,
                          field('seconds', $.literal),
                          optional($.keyword_seconds),
                        ),
                      ),
                    ),
                    $.identifier,
                  ),
                ),
              ),
            ),
            $._alter_database_file,
            seq($.keyword_modify, $.option),
            seq($.keyword_collate, $.identifier),
          ),
        ),
        seq(
          $.keyword_alter,
          $.keyword_database,
          $.keyword_scoped,
          $.keyword_configuration,
          choice(
            seq(optional(seq($.keyword_for, $.keyword_secondary)), $.keyword_set, $.option),
            // CLEAR PROCEDURE_CACHE [plan_handle]. PROCEDURE_CACHE is one
            // word, so it is its own keyword rather than two keywords or a
            // free identifier (a free identifier would also accept CLEAR
            // followed by any name). The handle is a varbinary literal or a
            // variable. A bare identifier would also match, and an optional
            // one in this trailing slot swallows a following statement's
            // label.
            seq(
              $.keyword_clear,
              $.keyword_procedure_cache,
              optional(choice($.literal, alias($._tsql_parameter, $.identifier))),
            ),
          ),
        ),
      ),
    ),

  // ALTER SCHEMA name TRANSFER [class::] object
  alter_schema: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_schema,
      $.identifier,
      $.keyword_transfer,
      optional(seq($._securable_class, '::')),
      $.object_reference,
    ),

  // ALTER [SERVER] ROLE name { ADD MEMBER name | DROP MEMBER name | WITH NAME = name }
  alter_role: ($) =>
    seq(
      $.keyword_alter,
      optional($.keyword_server),
      $.keyword_role,
      $.identifier,
      choice(
        seq($.keyword_add, $.keyword_member, $.identifier),
        seq($.keyword_drop, $.keyword_member, $.identifier),
        $.with_clause,
      ),
    ),

  // ALTER USER name WITH option [, ...]
  alter_user: ($) =>
    seq($.keyword_alter, $.keyword_user, $.identifier, alias($._login_with_clause, $.with_clause)),

  // ALTER LOGIN name { ENABLE | DISABLE | WITH option [, ...] | ADD/DROP CREDENTIAL name }
  alter_login: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_login,
      $.identifier,
      choice(
        $.keyword_enable,
        $.keyword_disable,
        alias($._login_with_clause, $.with_clause),
        seq(choice($.keyword_add, $.keyword_drop), $.identifier, $.identifier),
      ),
    ),

  // ALTER SEQUENCE name option [...]
  alter_sequence: ($) =>
    prec.right(
      seq($.keyword_alter, $.keyword_sequence, $.object_reference, repeat1($.sequence_option)),
    ),

  // ALTER AUTHORIZATION ON [class::] object TO { principal | SCHEMA OWNER }
  alter_authorization: ($) =>
    prec(
      1,
      seq(
        $.keyword_alter,
        $.keyword_authorization,
        $.keyword_on,
        optional(
          seq(
            choice($._securable_class, prec(1, seq($.keyword_availability, $.keyword_group))),
            '::',
          ),
        ),
        $.object_reference,
        $.keyword_to,
        choice(seq($.keyword_schema, $.keyword_owner), $.identifier),
      ),
    ),

  // ALTER EVENT SESSION name ON SERVER
  //   { [ADD EVENT ...] [ADD TARGET ...] [DROP EVENT name [, ...]]
  //     [DROP TARGET name [, ...]] [WITH (options)]
  //   | STATE = START | STOP }
  // STATE = value must be the statement's only clause — SQL Server rejects
  // combining it with ADD/DROP/WITH — so it is a separate alternative
  // rather than one more optional segment of event_session_body() (shared
  // with create_event_session in create.js, whose comment there explains
  // the fixed ADD/DROP/WITH clause order this assumes).
  alter_event_session: ($) =>
    prec.right(
      seq(
        $.keyword_alter,
        $.keyword_event,
        $.keyword_session,
        field('name', $.identifier),
        $.keyword_on,
        choice($.keyword_server, $.keyword_database),
        choice(event_session_body($), $.option),
      ),
    ),

  // ALTER QUEUE name { WITH queue_option [, ...] | REBUILD [WITH (...)] | REORGANIZE [WITH (...)] }   (Service Broker)
  // No prec.right, for the same trailing-WITH-vs-following-CTE reason
  // `truncate_statement` documents — see the `[$.alter_queue]` conflicts
  // entry in grammar.js.
  alter_queue: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_queue,
      $.object_reference,
      choice(
        alias($._alter_queue_with_clause, $.with_clause),
        seq($.keyword_rebuild, optional($._rebuild_partition), optional($.with_options)),
        seq($.keyword_reorganize, optional(choice($.with_clause, $.with_options))),
        seq($.keyword_move, $.keyword_to, $.identifier),
      ),
    ),

  // ALTER ASSEMBLY name [FROM 'path'|0x... [, ...]] [WITH option [, ...]]
  //   [DROP FILE {name [, ...] | ALL}] [ADD FILE FROM 'path'|0x... [AS name] [, ...]]
  // DROP FILE and ADD FILE are independently optional and may both appear
  // in one statement (replacing a source file is DROP then ADD, in that
  // order per SQL Server's own syntax reference) — not a mutually
  // exclusive choice. No prec.right: with neither DROP FILE nor ADD FILE
  // present, the trailing WITH has the same trailing-WITH-vs-following-CTE
  // ambiguity `alter_fulltext_catalog` documents — see the
  // `[$.alter_assembly]` conflicts entry in grammar.js.
  alter_assembly: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_assembly,
      $.identifier,
      optional($._alter_assembly_from),
      optional(alias($._alter_assembly_with_clause, $.with_clause)),
      optional($._alter_assembly_drop),
      optional($._alter_assembly_add),
    ),

  _alter_assembly_from: ($) =>
    seq(
      $.keyword_from,
      comma_list(choice($.literal, alias($._tsql_parameter, $.identifier)), true),
    ),

  _alter_assembly_drop: ($) =>
    seq(
      $.keyword_drop,
      $.keyword_file,
      choice($.keyword_all, comma_list(choice($.identifier, $.literal), true)),
    ),

  _alter_assembly_add: ($) =>
    seq(
      $.keyword_add,
      $.keyword_file,
      $.keyword_from,
      comma_list(
        seq($.literal, optional(seq($.keyword_as, choice($.identifier, $.literal)))),
        true,
      ),
    ),

  // ALTER FULLTEXT CATALOG name { REBUILD [WITH (ACCENT_SENSITIVITY = ON|OFF)] | REORGANIZE | AS DEFAULT }
  // No prec.right: SQL Server's real REBUILD form is the bare `with_clause`
  // (`REBUILD WITH ACCENT_SENSITIVITY = OFF`, no parentheses — `with_options`
  // was wrong here), and forcing the shift with prec.right would swallow an
  // unterminated statement's following CTE the same way it did for
  // `create_message_type` (see that rule's comment) — the
  // `[$.alter_fulltext_catalog]` conflicts entry lets GLR resolve both that
  // and the trailing WITH binding correctly instead.
  alter_fulltext_catalog: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_fulltext,
      $.keyword_catalog,
      $.identifier,
      choice(
        seq($.keyword_rebuild, optional($.with_clause)),
        $.keyword_reorganize,
        seq($.keyword_as, $.keyword_default),
      ),
    ),

  // ALTER FULLTEXT INDEX ON table
  //   { ENABLE | DISABLE
  //   | SET STOPLIST { SYSTEM | OFF | name } [WITH NO POPULATION]
  //   | SET SEARCH PROPERTY LIST { name | OFF } [WITH NO POPULATION]
  //   | SET CHANGE_TRACKING { MANUAL | AUTO | OFF } [WITH NO POPULATION]
  //   | ADD (column [, ...]) [WITH NO POPULATION]
  //   | DROP (column [, ...]) [WITH NO POPULATION]
  //   | START { FULL | INCREMENTAL | UPDATE } POPULATION
  //   | { STOP | PAUSE | RESUME } POPULATION
  //   | ALTER COLUMN column { ADD | DROP } STATISTICAL_SEMANTICS [WITH NO POPULATION] }
  // FULL/INCREMENTAL/UPDATE/POPULATION and the SET target words are bare
  // identifiers, the same treatment every other DDL option word gets.
  // SET's target is bounded to the two real shapes (a two-word target like
  // STOPLIST/CHANGE_TRACKING, or the four-word SEARCH PROPERTY LIST name)
  // rather than an unbounded `repeat1($.identifier)`, which would keep
  // consuming bare words past the option value and swallow a following
  // statement's label. "WITH NO POPULATION" reuses `with_clause` —
  // `option`'s own optional bare-value form already reads NO/POPULATION as
  // name/value.
  // STOP is anchored on a real `keyword_stop` (probed clean in both the
  // AS-less-alias and bare-column identifier positions, matching every
  // other keyword this grammar adds) rather than a second bare identifier
  // next to START's — a bare-identifier-pair catch-all would silently
  // accept any two words after the object reference.
  // No prec.right, for the same trailing-WITH-vs-following-CTE reason
  // `alter_fulltext_catalog` documents — see the `[$.alter_fulltext_index]`
  // conflicts entry in grammar.js.
  alter_fulltext_index: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_fulltext,
      $.keyword_index,
      $.keyword_on,
      $.object_reference,
      choice(
        $.keyword_enable,
        $.keyword_disable,
        seq(
          $.keyword_set,
          choice(
            seq($.identifier, $.identifier, $.identifier, optional('='), $.identifier),
            seq($.identifier, optional('='), $.identifier),
          ),
          optional($.with_clause),
        ),
        seq($.keyword_add, paren_list($.fulltext_index_column, true), optional($.with_clause)),
        seq($.keyword_drop, paren_list($.identifier, true), optional($.with_clause)),
        seq($.keyword_start, $.identifier, $.identifier),
        seq($.keyword_stop, $.identifier),
        seq(choice($.keyword_pause, $.keyword_resume), alias($._fulltext_population, $.identifier)),
        seq(
          $.keyword_alter,
          $.keyword_column,
          $.identifier,
          choice($.keyword_add, $.keyword_drop),
          $.keyword_statistical_semantics,
          optional($.with_clause),
        ),
      ),
    ),

  // ALTER PARTITION FUNCTION name() { SPLIT | MERGE } RANGE (boundary_value)
  // The boundary value is `_expression`, not `literal` — sliding-window
  // partition maintenance overwhelmingly passes a variable (`SPLIT RANGE
  // (@boundary)`) rather than a literal constant.
  alter_partition_function: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_partition,
      $.keyword_function,
      $.identifier,
      wrapped_in_parenthesis(),
      choice($.keyword_split, $.keyword_merge),
      $.keyword_range,
      wrapped_in_parenthesis($._expression),
    ),

  // ALTER PARTITION SCHEME name NEXT USED [filegroup]
  alter_partition_scheme: ($) =>
    prec.right(
      seq(
        $.keyword_alter,
        $.keyword_partition,
        $.keyword_scheme,
        $.identifier,
        $.keyword_next,
        $.keyword_used,
        optional($.identifier),
      ),
    ),

  // ALTER ROUTE name [WITH option [, ...]]   (Service Broker)
  // The bare `with_clause` mirrors `create_route`'s own WITH option list.
  // WITH is optional here — a no-op ALTER ROUTE with no options is valid —
  // which gives the trailing WITH the same trailing-WITH-vs-following-CTE
  // ambiguity `alter_fulltext_catalog` documents; see the `[$.alter_route]`
  // conflicts entry in grammar.js.
  alter_route: ($) => seq($.keyword_alter, $.keyword_route, $.identifier, optional($.with_clause)),
  _login_with_clause: ($) =>
    prec.right(
      seq(
        $.keyword_with,
        comma_list(
          choice(
            $.option,
            alias($._principal_password_option, $.option),
            alias($._principal_null_option, $.option),
            alias($._principal_no_credential, $.option),
          ),
          true,
        ),
      ),
    ),

  _principal_password_option: ($) =>
    choice(
      seq(
        field('name', $.identifier),
        '=',
        field('value', $.literal),
        alias($.keyword_old_password, $.identifier),
        '=',
        $.literal,
      ),
      seq(
        field('name', $.identifier),
        '=',
        field('value', seq($.literal, alias($.keyword_must_change, $.identifier))),
        optional(alias($.keyword_unlock, $.identifier)),
      ),
      seq(
        field('name', $.identifier),
        '=',
        field('value', seq($.literal, alias($.keyword_unlock, $.identifier))),
      ),
    ),

  _principal_null_option: ($) =>
    seq(field('name', $.identifier), '=', field('value', choice($.keyword_null, $.keyword_none))),

  _principal_no_credential: ($) =>
    seq(
      field('name', alias($.keyword_no, $.identifier)),
      field('value', alias($.keyword_credential, $.identifier)),
    ),

  _alter_assembly_with_clause: ($) =>
    prec.right(
      seq(
        $.keyword_with,
        comma_list(choice($.option, alias($._assembly_unchecked_data, $.option)), true),
      ),
    ),

  _assembly_unchecked_data: ($) =>
    seq(
      field('name', alias($.keyword_unchecked, $.identifier)),
      field('value', alias($.keyword_data, $.identifier)),
    ),

  alter_application_role: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_application,
      $.keyword_role,
      field('name', $.identifier),
      $.with_clause,
    ),

  alter_credential: ($) =>
    seq(
      $.keyword_alter,
      optional(seq($.keyword_database, $.keyword_scoped)),
      $.keyword_credential,
      field('name', $.identifier),
      $.with_clause,
    ),

  alter_broker_priority: ($) => seq($.keyword_alter, $._broker_priority_body),

  alter_message_type: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_message,
      $.keyword_type,
      field('name', $.identifier),
      $.identifier,
      '=',
      $.identifier,
      optional(
        seq(
          $.keyword_with,
          $.keyword_schema,
          $.keyword_collection,
          field('name', $.object_reference),
        ),
      ),
    ),

  alter_service: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_service,
      field('name', $.identifier),
      choice(
        seq(
          $.keyword_on,
          $.keyword_queue,
          $.object_reference,
          optional($._alter_service_contracts),
        ),
        $._alter_service_contracts,
      ),
    ),

  _alter_service_contracts: ($) =>
    paren_list(seq(choice($.keyword_add, $.keyword_drop), $.keyword_contract, $.identifier), true),

  alter_remote_service_binding: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_remote,
      $.keyword_service,
      $.keyword_binding,
      field('name', $.identifier),
      alias($._remote_binding_with_clause, $.with_clause),
    ),

  alter_resource_governor: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_resource,
      $.keyword_governor,
      choice(
        $.keyword_reconfigure,
        $.keyword_disable,
        seq($.keyword_reset, $.keyword_statistics),
        alias($._resource_governor_options, $.with_options),
      ),
    ),

  _resource_governor_options: ($) =>
    seq(
      $.keyword_with,
      paren_list(choice($.option, alias($._principal_null_option, $.option)), true),
    ),

  alter_resource_pool: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_resource,
      $.keyword_pool,
      field('name', $.identifier),
      alias($._resource_pool_options, $.with_options),
    ),

  alter_workload_group: ($) =>
    prec.right(
      seq(
        $.keyword_alter,
        $.keyword_workload,
        $.keyword_group,
        field('name', $.identifier),
        $._workload_group_tail,
      ),
    ),

  alter_search_property_list: ($) =>
    seq(
      $.keyword_alter,
      $.keyword_search,
      $.keyword_property,
      $.keyword_list,
      field('name', $.identifier),
      choice(seq($.keyword_add, $.literal, $.with_options), seq($.keyword_drop, $.literal)),
    ),
};
