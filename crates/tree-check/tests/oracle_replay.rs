//! Replays the SQL Server oracle against the current grammar (ADR-0002).
//!
//! Every case in oracle/data/kit/cases.jsonl and oracle/data/probes/*.jsonl is judged with tree-check (clean or
//! error) under each session whose engine verdicts are recorded, and compared with the committed baseline
//! oracle/data/expected.json; the edit histories in oracle/data/kit/*edits.jsonl compare incremental and fresh
//! parses. Engine verdicts (oracle/data/verdicts/*.json) give each case's class: a case is positive when SQL
//! Server accepts it at any recorded compatibility level.
//!
//! The test fails when the results differ from the baseline, an engine-accepted case has an error, or
//! oracle/data/rejected-clean.json does not match the rejected-but-clean cases. With ORACLE_REPLAY_UPDATE=1 it
//! rewrites expected.json instead of comparing, after the acceptance and classification checks pass.

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::{env, fs};
use tree_check::{QuotedIdentifier, edits, grammar_parser, inspect_with_quoted_identifier, parse};

/// The classes a rejected-but-clean case may have (oracle/data/rejected-clean.json, ADR-0004).
const CLASSES: [&str; 5] = ["gap", "context", "version", "environment", "runner"];
const SESSIONS: [&str; 2] = ["on", "off"];

/// Engine and level ("17.0.1000.7@170") to the error numbers, or a marker such as "UNSUPPORTED_CONTROL".
type Levels = BTreeMap<String, Value>;

struct CaseSet {
    file: String,
    sha: String,
    cases: Vec<(String, String)>,
}

#[derive(Debug, PartialEq)]
struct Case {
    id: String,
    source: String,
    session: &'static str,
}

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .fold(String::new(), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

fn read_jsonl(text: &str) -> Vec<Value> {
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

/// Files in dir whose names end with suffix, in name order, as paths relative to the repository root.
fn files(dir: &str, suffix: &str) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(root().join(dir))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.ends_with(suffix))
        .collect();
    names.sort();
    names
        .into_iter()
        .map(|name| format!("{dir}/{name}"))
        .collect()
}

/// Oracle case sets carry the sha256 of each source; a mismatch means the file was edited by hand.
fn read_set(file: &str) -> CaseSet {
    let bytes = fs::read(root().join(file)).unwrap();
    let cases = read_jsonl(std::str::from_utf8(&bytes).unwrap())
        .into_iter()
        .map(|c| {
            let id = c["id"].as_str().unwrap().to_string();
            let source = c["source"].as_str().unwrap().to_string();
            assert_eq!(
                Some(sha256(source.as_bytes()).as_str()),
                c["sha256"].as_str(),
                "source hash mismatch for {id}"
            );
            (id, source)
        })
        .collect();
    CaseSet {
        file: file.into(),
        sha: sha256(&bytes),
        cases,
    }
}

/// Historical verdicts record SESSIONPROPERTY as 1/0; explicit names are accepted as well.
fn quoted_identifier(meta: &Value) -> Result<&'static str, String> {
    let value = &meta["session_set"]["quoted_identifier"];
    match value {
        Value::Null => Ok("on"),
        Value::Number(n) if n.as_u64() == Some(1) => Ok("on"),
        Value::Number(n) if n.as_u64() == Some(0) => Ok("off"),
        Value::String(s) if s.eq_ignore_ascii_case("on") => Ok("on"),
        Value::String(s) if s.eq_ignore_ascii_case("off") => Ok("off"),
        _ => Err(format!(
            "unknown quoted_identifier session setting: {value}"
        )),
    }
}

fn session_id(id: &str, session: &str) -> String {
    if session == "on" {
        id.into()
    } else {
        format!("{id}@qi-off")
    }
}

/// Merges engine observations per session; a positive ON verdict never hides an OFF rejection of the same source.
fn merge_verdicts(
    sets: &[CaseSet],
    observations: &[(String, Value)],
) -> Result<(Vec<Case>, BTreeMap<String, Levels>), String> {
    let mut verdicts: BTreeMap<String, Levels> = BTreeMap::new();
    let mut covered = BTreeSet::new();
    for (file, v) in observations {
        if v["meta"]["mode"] != "PARSEONLY" {
            return Err(format!("{file}: only PARSEONLY verdicts count"));
        }
        let set = sets
            .iter()
            .find(|s| v["meta"]["cases_sha256"] == s.sha.as_str())
            .ok_or(format!(
                "{file}: verdicts were made from cases that are not in the repository"
            ))?;
        let session = quoted_identifier(&v["meta"])?;
        covered.insert(format!("{}@{session}", set.file));
        let engine = match &v["meta"]["engine"]["product_version"] {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        for (id, _) in &set.cases {
            let levels = v["verdicts"][id]
                .as_object()
                .ok_or(format!("{file}: no verdict for {id}"))?;
            let merged = verdicts.entry(session_id(id, session)).or_default();
            for (level, errors) in levels {
                merged.insert(format!("{engine}@{level}"), errors.clone());
            }
        }
    }
    for set in sets {
        for session in SESSIONS {
            if !covered.contains(&format!("{}@{session}", set.file)) {
                return Err(format!(
                    "{}: no {} verdict file",
                    set.file,
                    session.to_uppercase()
                ));
            }
        }
    }
    let cases = sets
        .iter()
        .flat_map(|s| &s.cases)
        .flat_map(|(id, source)| {
            SESSIONS
                .into_iter()
                .filter(|session| verdicts.contains_key(&session_id(id, session)))
                .map(|session| Case {
                    id: session_id(id, session),
                    source: source.clone(),
                    session,
                })
        })
        .collect();
    Ok((cases, verdicts))
}

/// A case is accepted when any judged level has no error; UNSUPPORTED_CONTROL never counts as accepted.
fn is_accepted(levels: &Levels) -> bool {
    levels
        .values()
        .any(|errors| errors.as_array().is_some_and(Vec::is_empty))
}

#[derive(Debug, PartialEq)]
struct Change {
    id: String,
    from: String,
    to: String,
    /// An engine-accepted case that was clean and now has an error.
    regression: bool,
}

fn compare(
    expected: &BTreeMap<String, String>,
    current: &BTreeMap<String, String>,
    positive: &BTreeMap<String, bool>,
) -> Vec<Change> {
    let ids: BTreeSet<&String> = expected.keys().chain(current.keys()).collect();
    ids.into_iter()
        .filter(|id| expected.get(*id) != current.get(*id))
        .map(|id| {
            let from = expected.get(id).map_or("absent", String::as_str);
            let to = current.get(id).map_or("absent", String::as_str);
            Change {
                id: id.clone(),
                from: from.into(),
                to: to.into(),
                regression: positive.get(id) == Some(&true) && from == "clean" && to == "error",
            }
        })
        .collect()
}

/// Rejected-but-clean cases without a valid class, and classified cases that are no longer rejected-but-clean.
fn classify(
    rejected_clean: &[String],
    classification: &Map<String, Value>,
) -> (Vec<String>, Vec<String>) {
    let unclassified = rejected_clean
        .iter()
        .filter(|id| {
            !classification
                .get(id.as_str())
                .and_then(|c| c["class"].as_str())
                .is_some_and(|class| CLASSES.contains(&class))
        })
        .cloned()
        .collect();
    let stale = classification
        .keys()
        .filter(|id| !rejected_clean.contains(id))
        .cloned()
        .collect();
    (unclassified, stale)
}

#[derive(Debug, Default)]
struct Matrix {
    accepted_clean: usize,
    accepted_error: usize,
    rejected_error: usize,
    rejected_clean: usize,
    total: usize,
}

impl Matrix {
    fn agree(&self) -> usize {
        self.accepted_clean + self.rejected_error
    }

    fn percent(&self) -> String {
        format!("{:.2}", self.agree() as f64 * 100.0 / self.total as f64)
    }
}

/// A per-level table counts only the cases that engine and level judged.
fn matrix<'a>(
    cases: impl IntoIterator<Item = &'a Case>,
    verdicts: &BTreeMap<String, Levels>,
    current: &BTreeMap<String, String>,
    level: Option<&str>,
) -> Matrix {
    let mut m = Matrix::default();
    for case in cases {
        let levels = &verdicts[&case.id];
        let accepted = match level {
            None => is_accepted(levels),
            Some(level) => match levels.get(level).and_then(Value::as_array) {
                Some(errors) => errors.is_empty(),
                None => continue,
            },
        };
        let error = current.get(&case.id).map(String::as_str) == Some("error");
        *match (accepted, error) {
            (true, false) => &mut m.accepted_clean,
            (true, true) => &mut m.accepted_error,
            (false, true) => &mut m.rejected_error,
            (false, false) => &mut m.rejected_clean,
        } += 1;
        m.total += 1;
    }
    m
}

fn read_json(file: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(root().join(file)).unwrap()).unwrap()
}

#[test]
fn oracle_replay() {
    // Case sets: grammar-kit's cases plus the probes measured while fixing defects (oracle/data/probes).
    let mut set_files = vec!["oracle/data/kit/cases.jsonl".to_string()];
    set_files.extend(files("oracle/data/probes", ".jsonl"));
    let sets: Vec<CaseSet> = set_files.iter().map(|f| read_set(f)).collect();
    let sources = sets.iter().map(|s| s.cases.len()).sum::<usize>();
    let unique: BTreeSet<&String> = sets
        .iter()
        .flat_map(|s| &s.cases)
        .map(|(id, _)| id)
        .collect();
    assert_eq!(unique.len(), sources, "case IDs must be unique across sets");
    let observations: Vec<(String, Value)> = files("oracle/data/verdicts", ".json")
        .into_iter()
        .map(|file| {
            let data = read_json(&file);
            (file, data)
        })
        .collect();
    let (cases, verdicts) = merge_verdicts(&sets, &observations).unwrap();
    let positive: BTreeMap<String, bool> = cases
        .iter()
        .map(|c| (c.id.clone(), is_accepted(&verdicts[&c.id])))
        .collect();

    let mut parser = grammar_parser().unwrap();
    let current: BTreeMap<String, String> = cases
        .iter()
        .map(|c| {
            let setting = match c.session {
                "on" => QuotedIdentifier::On,
                _ => QuotedIdentifier::Off,
            };
            let tree = parse(&mut parser, c.source.as_bytes()).unwrap();
            let ok = inspect_with_quoted_identifier(&tree, c.source.as_bytes(), setting).ok();
            (c.id.clone(), if ok { "clean" } else { "error" }.to_string())
        })
        .collect();
    // Session settings do not change the grammar tree; edit histories compare that shared tree once.
    let mut incremental = Map::new();
    for file in files("oracle/data/kit", "edits.jsonl") {
        let text = fs::read_to_string(root().join(&file)).unwrap();
        for history in edits::read_histories(&text).unwrap() {
            let steps = edits::check_history(&mut parser, &history).unwrap();
            if !steps.is_empty() {
                incremental.insert(history.id, steps.into());
            }
        }
    }

    let expected_file = "oracle/data/expected.json";
    let expected = read_json(expected_file);
    let expected_cases: BTreeMap<String, String> =
        serde_json::from_value(expected["cases"].clone()).unwrap();
    let changes = compare(&expected_cases, &current, &positive);
    let incremental = Value::Object(incremental);
    let incremental_changed = expected["incremental_differences"] != incremental;

    let levels: BTreeSet<&String> = verdicts.values().flat_map(BTreeMap::keys).collect();
    let union = matrix(&cases, &verdicts, &current, None);
    let ledger = read_json("oracle/data/rejected-clean.json");
    let classification = ledger["cases"].as_object().unwrap();
    let rejected_clean: Vec<String> = cases
        .iter()
        .filter(|c| !positive[&c.id] && current[&c.id] == "clean")
        .map(|c| c.id.clone())
        .collect();
    let (unclassified, stale) = classify(&rejected_clean, classification);
    let by_class = CLASSES.map(|class| {
        let n = rejected_clean
            .iter()
            .filter(|id| {
                classification
                    .get(id.as_str())
                    .is_some_and(|c| c["class"] == class)
            })
            .count();
        format!("{class} {n}")
    });

    let mut summary = vec![
        "### SQL Server oracle replay".to_string(),
        format!(
            "- Cases: {} session/case pairs ({sources} sources); engine-accepted at some level: {}",
            cases.len(),
            positive.values().filter(|p| **p).count()
        ),
        format!(
            "- Agreement over all levels: {}/{} ({} %): accepted&clean {}, accepted&error {}, rejected&error {}, rejected&clean {}",
            union.agree(),
            union.total,
            union.percent(),
            union.accepted_clean,
            union.accepted_error,
            union.rejected_error,
            union.rejected_clean
        ),
    ];
    for session in SESSIONS {
        let m = matrix(
            cases.iter().filter(|c| c.session == session),
            &verdicts,
            &current,
            None,
        );
        summary.push(format!(
            "- QUOTED_IDENTIFIER {}: {} cases, accepted&error {}, rejected&clean {}",
            session.to_uppercase(),
            m.total,
            m.accepted_error,
            m.rejected_clean
        ));
    }
    for level in &levels {
        let m = matrix(&cases, &verdicts, &current, Some(level));
        summary.push(format!(
            "- {level}: {}/{} ({} %), accepted&error {}",
            m.agree(),
            m.total,
            m.percent(),
            m.accepted_error
        ));
    }
    summary.push(format!(
        "- Rejected but clean by class (oracle/data/rejected-clean.json): {}",
        by_class.join(", ")
    ));
    summary.extend(unclassified.iter().map(|id| {
        format!("  - UNCLASSIFIED {id}: rejected by every engine but clean; classify it in oracle/data/rejected-clean.json")
    }));
    summary.extend(stale.iter().map(|id| {
        format!("  - STALE {id}: classified but no longer rejected-and-clean; remove it from oracle/data/rejected-clean.json")
    }));
    summary.push(format!(
        "- Edit histories with incremental differences: {}",
        incremental.as_object().unwrap().len()
    ));
    summary.push(format!(
        "- Changes against {expected_file}: {}{}",
        changes.len(),
        if incremental_changed {
            " (+ incremental differences changed)"
        } else {
            ""
        }
    ));
    summary.extend(changes.iter().map(|c| {
        format!(
            "  - {}{}: {} -> {}",
            if c.regression { "REGRESSION " } else { "" },
            c.id,
            c.from,
            c.to
        )
    }));
    let summary = summary.join("\n");
    println!("{summary}");
    if let Some(path) = env::var_os("GITHUB_STEP_SUMMARY") {
        let mut text = fs::read_to_string(&path).unwrap_or_default();
        text.push_str(&summary);
        text.push('\n');
        fs::write(path, text).unwrap();
    }

    assert_eq!(
        union.accepted_error, 0,
        "engine-accepted cases must be clean under their recorded session; refusing the replay or baseline update"
    );
    assert!(
        unclassified.is_empty() && stale.is_empty(),
        "oracle/data/rejected-clean.json does not match the rejected-but-clean cases (see UNCLASSIFIED/STALE above)"
    );
    if env::var_os("ORACLE_REPLAY_UPDATE").is_some_and(|v| v == "1") {
        let lines: Vec<String> = current
            .iter()
            .map(|(id, v)| {
                format!(
                    "    {}: {}",
                    Value::from(id.as_str()),
                    Value::from(v.as_str())
                )
            })
            .collect();
        fs::write(
            root().join(expected_file),
            format!(
                "{{\n  \"cases\": {{\n{}\n  }},\n  \"incremental_differences\": {incremental}\n}}\n",
                lines.join(",\n")
            ),
        )
        .unwrap();
        println!("Updated {expected_file}");
        return;
    }
    assert!(
        changes.is_empty() && !incremental_changed,
        "results differ from {expected_file}; review the changes, then rerun with ORACLE_REPLAY_UPDATE=1 in the same pull request"
    );
}

#[test]
fn only_an_engine_accepted_case_going_from_clean_to_error_is_a_regression() {
    let map = |pairs: &[(&str, &str)]| -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    };
    let positive = [
        ("pos", true),
        ("neg", false),
        ("fixed", true),
        ("added", true),
    ]
    .map(|(k, v)| (k.to_string(), v))
    .into();
    let changes = compare(
        &map(&[("pos", "clean"), ("neg", "error"), ("fixed", "error")]),
        &map(&[
            ("pos", "error"),
            ("neg", "clean"),
            ("fixed", "clean"),
            ("added", "clean"),
        ]),
        &positive,
    );
    let shown: Vec<String> = changes
        .iter()
        .map(|c| format!("{}:{}->{}:{}", c.id, c.from, c.to, c.regression))
        .collect();
    assert_eq!(
        shown,
        [
            "added:absent->clean:false",
            "fixed:error->clean:false",
            "neg:error->clean:false",
            "pos:clean->error:true",
        ]
    );
}

#[test]
fn every_rejected_but_clean_case_needs_a_known_class_and_no_entry_may_outlive_its_case() {
    let ledger = |v: Value| v.as_object().unwrap().clone();
    let ids = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let classification = ledger(serde_json::json!({
        "a": {"class": "gap"}, "b": {"class": "guess"}, "gone": {"class": "context"}
    }));
    assert_eq!(
        classify(&ids(&["a", "b", "c"]), &classification),
        (ids(&["b", "c"]), ids(&["gone"]))
    );
    assert_eq!(
        classify(
            &ids(&["a"]),
            &ledger(serde_json::json!({"a": {"class": "environment"}}))
        ),
        (vec![], vec![])
    );
}

#[test]
fn quoted_identifier_sessions_remain_separate_when_observations_share_a_source_and_engine() {
    let sets = [CaseSet {
        file: "cases".into(),
        sha: "hash".into(),
        cases: vec![("a".into(), "SELECT \"a\";".into())],
    }];
    let observation = |value: Value, errors: Value| {
        (
            format!("qi-{value}"),
            serde_json::json!({
                "meta": {
                    "mode": "PARSEONLY",
                    "session_set": {"quoted_identifier": value},
                    "cases_sha256": "hash",
                    "engine": {"product_version": "17"},
                },
                "verdicts": {"a": {"170": errors}},
            }),
        )
    };
    let on = observation(1.into(), serde_json::json!([]));
    let off = observation(0.into(), serde_json::json!([102]));
    let error =
        |observations: &[(String, Value)]| merge_verdicts(&sets, observations).err().unwrap();
    assert!(error(std::slice::from_ref(&on)).contains("no OFF verdict file"));
    assert!(error(std::slice::from_ref(&off)).contains("no ON verdict file"));
    let (cases, verdicts) = merge_verdicts(&sets, &[on, off]).unwrap();
    assert_eq!(
        cases
            .iter()
            .map(|c| (c.id.as_str(), c.session))
            .collect::<Vec<_>>(),
        [("a", "on"), ("a@qi-off", "off")]
    );
    assert!(is_accepted(&verdicts["a"]));
    assert!(!is_accepted(&verdicts["a@qi-off"]));
    assert_eq!(quoted_identifier(&serde_json::json!({})), Ok("on"));
    assert_eq!(
        quoted_identifier(&serde_json::json!({"session_set": {"quoted_identifier": "OFF"}})),
        Ok("off")
    );
    assert!(
        quoted_identifier(&serde_json::json!({"session_set": {"quoted_identifier": "guess"}}))
            .unwrap_err()
            .contains("unknown")
    );
}

#[test]
fn the_acceptance_matrix_counts_an_accepted_error_separately_from_rejected_clean_in_another_session()
 {
    let case = |id: &str, session| Case {
        id: id.into(),
        source: String::new(),
        session,
    };
    let cases = [case("a", "on"), case("a@qi-off", "off")];
    let levels = |errors: Value| Levels::from([("170".to_string(), errors)]);
    let verdicts = BTreeMap::from([
        ("a".to_string(), levels(serde_json::json!([]))),
        ("a@qi-off".to_string(), levels(serde_json::json!([102]))),
    ]);
    let current = BTreeMap::from([
        ("a".to_string(), "error".to_string()),
        ("a@qi-off".to_string(), "clean".to_string()),
    ]);
    let m = matrix(&cases, &verdicts, &current, None);
    assert_eq!((m.accepted_error, m.rejected_clean, m.total), (1, 1, 2));
}
