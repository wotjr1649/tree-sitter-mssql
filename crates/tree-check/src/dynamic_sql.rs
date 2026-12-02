//! Dynamic SQL payloads: the string literals that SQL Server runs as a separate batch.
//!
//! [`dynamic_sql`] finds the literal of `EXEC('...')`/`EXECUTE('...')`, each literal operand of
//! `EXEC('...' + @v + '...')`, and the first (batch text) argument of `sp_executesql`, the same places
//! queries/injections.scm marks for editors. Unlike the injection query, each payload is unescaped (the `N`
//! prefix and the quotes are removed and `''` becomes `'`), so the text can be parsed as T-SQL, and its offset
//! map leads every byte of that text back to the source. SQL built in a variable (`EXEC(@sql)`) is out of reach.

use crate::tree::preorder;
use std::ops::Range;
use tree_sitter::{Node, Tree};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DynamicSqlKind {
    /// The literal of `EXEC('...')` or `EXECUTE('...')`.
    Exec,
    /// One literal operand of `EXEC('...' + @v + '...')`; the variables between operands are unknown.
    ExecConcat,
    /// The first argument of `sp_executesql`, positional or named.
    SpExecuteSql,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DynamicSql {
    pub kind: DynamicSqlKind,
    /// The whole literal in the source, `N` prefix and quotes included.
    pub literal: Range<usize>,
    /// The unescaped payload bytes.
    pub text: Vec<u8>,
    /// `offsets[i]` is the source byte of `text[i]` (the first quote of an escaped pair);
    /// `offsets[text.len()]` is the closing quote, so a range `a..b` of `text` maps to
    /// `offsets[a]..offsets[b]`. For nested dynamic SQL, compose the maps: `outer.offsets[inner.offsets[i]]`.
    pub offsets: Vec<usize>,
}

/// The dynamic SQL payloads of a tree, in document order.
pub fn dynamic_sql(tree: &Tree, source: &[u8]) -> Vec<DynamicSql> {
    let mut payloads = Vec::new();
    for statement in preorder(tree.root_node()).filter(|n| n.kind() == "execute_statement") {
        let mut cursor = statement.walk();
        let children: Vec<Node> = statement.named_children(&mut cursor).collect();
        // The node right after EXEC/EXECUTE, and the first argument after the procedure name.
        let after = |kinds: &[&str]| {
            let at = children.iter().position(|n| kinds.contains(&n.kind()))?;
            children.get(at + 1).copied()
        };
        if let Some(first) = after(&["keyword_exec", "keyword_execute"]) {
            if first.kind() == "binary_expression" {
                let mut operands = Vec::new();
                concat_operands(first, &mut operands);
                payloads.extend(
                    operands
                        .into_iter()
                        .filter_map(|n| unescape(DynamicSqlKind::ExecConcat, n, source)),
                );
            } else {
                payloads.extend(unescape(DynamicSqlKind::Exec, first, source));
            }
        }
        let procedure = statement.child_by_field_name("procedure");
        let is_sp_executesql = procedure
            .and_then(|p| p.child_by_field_name("name"))
            .and_then(|name| name.utf8_text(source).ok())
            .is_some_and(|name| {
                name.trim_matches(['[', ']', '"'])
                    .eq_ignore_ascii_case("sp_executesql")
            });
        if is_sp_executesql
            && let Some(argument) = after(&["object_reference"])
            && argument.kind() == "exec_argument"
            && let Some(value) = argument.child_by_field_name("value")
        {
            payloads.extend(unescape(DynamicSqlKind::SpExecuteSql, value, source));
        }
    }
    payloads
}

/// The operands of a `+` chain, in source order.
fn concat_operands<'tree>(node: Node<'tree>, out: &mut Vec<Node<'tree>>) {
    let plus = node
        .child_by_field_name("operator")
        .is_some_and(|op| op.kind() == "+");
    if node.kind() != "binary_expression" || !plus {
        out.push(node);
        return;
    }
    for field in ["left", "right"] {
        if let Some(child) = node.child_by_field_name(field) {
            concat_operands(child, out);
        }
    }
}

/// The payload of a string literal node; `None` for anything else, such as a number or a variable.
fn unescape(kind: DynamicSqlKind, node: Node, source: &[u8]) -> Option<DynamicSql> {
    if node.kind() != "literal" || node.has_error() {
        return None;
    }
    let literal = node.byte_range();
    let bytes = &source[literal.clone()];
    let open = usize::from(matches!(bytes.first(), Some(b'N' | b'n')));
    if bytes.get(open) != Some(&b'\'') || bytes.len() < open + 2 || bytes.last() != Some(&b'\'') {
        return None;
    }
    let (mut text, mut offsets) = (Vec::new(), Vec::new());
    let mut at = open + 1;
    let close = bytes.len() - 1;
    while at < close {
        text.push(bytes[at]);
        offsets.push(literal.start + at);
        at += if bytes[at] == b'\'' { 2 } else { 1 };
    }
    offsets.push(literal.start + close);
    Some(DynamicSql {
        kind,
        literal,
        text,
        offsets,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use DynamicSqlKind::*;

    fn payloads(sql: &str) -> Vec<DynamicSql> {
        let mut parser = crate::grammar_parser().unwrap();
        let tree = crate::parse(&mut parser, sql.as_bytes()).unwrap();
        assert!(!tree.root_node().has_error(), "{sql}");
        let found = dynamic_sql(&tree, sql.as_bytes());
        for p in &found {
            // Every payload byte comes from its source byte, an escaped quote from the pair's first quote.
            assert_eq!(p.offsets.len(), p.text.len() + 1);
            for (i, byte) in p.text.iter().enumerate() {
                assert_eq!(sql.as_bytes()[p.offsets[i]], *byte, "{sql}");
            }
            assert_eq!(p.offsets[p.text.len()], p.literal.end - 1);
        }
        found
    }

    fn texts(sql: &str) -> Vec<(DynamicSqlKind, String)> {
        payloads(sql)
            .into_iter()
            .map(|p| (p.kind, String::from_utf8(p.text).unwrap()))
            .collect()
    }

    #[test]
    fn exec_literals_lose_the_n_prefix_and_doubled_quotes() {
        let sql = "EXEC('SELECT ''a'''); execute (N'SELECT ''한'' AS x');";
        let found = payloads(sql);
        assert_eq!(found[0].literal, 5..19);
        assert_eq!(found[1].literal.start, sql.find("N'").unwrap());
        assert_eq!(
            texts(sql),
            [
                (Exec, "SELECT 'a'".into()),
                (Exec, "SELECT '한' AS x".into())
            ]
        );
        // The quote after "a" maps to the first quote of its escaped pair, the end to the closing quote.
        let quote = found[0].text.iter().rposition(|b| *b == b'\'').unwrap();
        assert_eq!(
            &sql[found[0].offsets[quote]..found[0].offsets[quote + 1]],
            "''"
        );
        assert_eq!(texts("EXEC('');"), [(Exec, String::new())]);
    }

    #[test]
    fn each_literal_operand_of_a_concatenation_is_its_own_payload() {
        assert_eq!(
            texts("EXEC('SELECT ' + @v + N' FROM t' + @w + 'WHERE ''x'' = 1' + 2);"),
            [
                (ExecConcat, "SELECT ".into()),
                (ExecConcat, " FROM t".into()),
                (ExecConcat, "WHERE 'x' = 1".into()),
            ]
        );
    }

    #[test]
    fn sp_executesql_gives_only_its_first_argument() {
        assert_eq!(
            texts(
                "EXEC sp_executesql N'SELECT @p', N'@p int', @p = 1;
                 EXEC @rc = sys.SP_EXECUTESQL @stmt = N'SELECT 2', @params = N'@q int', @q = 'x';
                 EXEC [sp_executesql] N'SELECT 3';"
            ),
            [
                (SpExecuteSql, "SELECT @p".into()),
                (SpExecuteSql, "SELECT 2".into()),
                (SpExecuteSql, "SELECT 3".into()),
            ]
        );
    }

    #[test]
    fn variables_options_and_ordinary_procedure_arguments_are_not_payloads() {
        assert!(
            texts(
                "DECLARE @sql nvarchar(max) = N'SELECT 1'; EXEC (@sql); EXEC sp_executesql @sql;
                 EXEC p 'SELECT 1'; EXEC dbo.sp_executesqlx N'SELECT 1'; SELECT 'EXEC(''x'')';"
            )
            .is_empty()
        );
        assert_eq!(
            texts("EXEC ('SELECT 3') AS USER = 'u'; EXEC (N'SELECT 4') AT srv;"),
            [(Exec, "SELECT 3".into()), (Exec, "SELECT 4".into())]
        );
    }

    #[test]
    fn payloads_inside_modules_are_found() {
        assert_eq!(
            texts("CREATE PROCEDURE dbo.p AS BEGIN EXEC('SELECT 1'); END;"),
            [(Exec, "SELECT 1".into())]
        );
    }

    #[test]
    fn nested_exec_maps_back_to_the_source_through_both_layers() {
        let sql = "EXEC('EXEC(N''SELECT ''''x'''''')');";
        let outer = payloads(sql);
        assert_eq!(outer.len(), 1);
        let outer_text = String::from_utf8(outer[0].text.clone()).unwrap();
        assert_eq!(outer_text, "EXEC(N'SELECT ''x''')");
        let inner = payloads(&outer_text);
        assert_eq!(
            inner
                .iter()
                .map(|p| (p.kind, p.text.as_slice()))
                .collect::<Vec<_>>(),
            [(Exec, b"SELECT 'x'".as_slice())]
        );
        let x = inner[0].text.iter().position(|b| *b == b'x').unwrap();
        let at = outer[0].offsets[inner[0].offsets[x]];
        assert_eq!(at, sql.find('x').unwrap());
    }
}
