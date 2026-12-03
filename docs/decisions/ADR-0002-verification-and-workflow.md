# ADR-0002: Verification model and workflow toward complete T-SQL support

- Status: accepted (owner decisions, 2026-11-15); the WASM interface in the consequences superseded by
  [ADR-0008](ADR-0008-rust-consumers.md)
- Date: 2026-11-15

## Context

The goal is complete T-SQL support with zero defects (ADR-0001: SQL Server's parser is the reference). Measurements on
2026-11-15:

- The original grammar's v1.0.0 agrees with SQL Server 2025 LocalDB 17.0.1000.7 (`SET PARSEONLY ON`) on 386 of 681 judged cases at
  compatibility level 170 (56.7 %). The 726 cases from tree-sitter-grammar-kit hold 708 distinct sources.
- grammar-kit carries a patch chain against the same base tree as this repository's commit `2e34d86e`. Applied there,
  it reaches 514 of 681 (75.5 %), but turns 6 engine-accepted cases into `ERROR`. It also fails 81 of 370 current
  corpus cases and 2 fixtures, removes 15 node kinds, and grows `src/parser.c` from 30.4 MB to 68.7 MB (states 15,192 →
  35,879). Merging it with this repository's sources conflicts in 15 hunks across 7 files.
- The tree-sitter CLI's parse summary (`successful parses`, exit code) can report success for trees that contain `ERROR`
  or only zero-width nodes, for example `SELECT * FROM dbo.t WITH (FORCESEEK(2(a)));`.
- All 773 grammar rules are reachable, and each of the 18 `conflicts` entries is required. Removing any one of them makes
  generation fail.

## Decision

1. **Definition of complete support.** A surface inventory lists every T-SQL statement, its sub-forms, the lexical rules
   and the environment settings. It is built from the Microsoft T-SQL reference (with a recorded access date) and
   cross-checked against the production rules of Microsoft's SqlScriptDOM grammar (MIT). Each cell needs:
   - a positive case and an adjacent negative case
   - the expected tree
   - an edit history where relevant
   - an engine verdict

   Complete support means every declared cell passes and none is unknown or unimplemented. A cell with only an
   issue attached is not done. The inventory includes `QUOTED_IDENTIFIER OFF` and the client syntax (`GO`, sqlcmd)
   as cells.
2. **Definition of zero defects.** Within the verified surface the following are all zero:
   - syntax false negatives (engine accepts, tree has `ERROR`/`MISSING`)
   - syntax false positives (engine rejects with a syntax error, tree is clean)
   - unintended changes to node kinds, fields, ranges or query results
   - new fresh-versus-incremental differences
   - crashes and hangs

   A known exception that remains is reported as "no new regressions, N known exceptions", not as zero.
   Context-dependent rejections (conflicting hints, boolean versus scalar, names, permissions) are not grammar
   defects. The check layer in `crates/tree-check` rejects those the parse tree alone decides (ADR-0003, ADR-0004);
   the rest, which need names, types or the catalog, are classified `contextual`.
3. **Verified engine profile.** SQL Server 2025 (17.x) at every compatibility level it supports: 100, 110, 120,
   130, 140, 150, 160 and 170 (owner decision, 2026-11-15; first measured the same day on LocalDB 17.0.1000.7: levels
   100 to 120 gave identical verdicts on the 726 cases, and 15 cases change verdict between levels).
   Real older engines are verified too (owner decision, 2026-11-16), each at the levels it supports, in Linux
   containers pinned by digest:

   | Engine | Levels |
   | --- | --- |
   | SQL Server 2017 CU31 (14.0.3570.2) | 100–140 |
   | SQL Server 2019 CU32 (15.0.4510.2) | 100–150 |
   | SQL Server 2022 CU28 (16.0.4325.4) | 100–160 |
   | SQL Server 2025 CU11 (17.0.5065.9) | 100–170 |

   - A case is positive if any verified engine and level accepts it. It is a syntax negative only if every one of
     them rejects it on syntax grounds.
   - Differences between engines are recorded, not overwritten. Linux rejects non-SQL-Server OPENROWSET providers
     with 7222, which is a platform difference and not syntax.
   - SQL Server 2008 to 2016 (Windows only) and Azure are marked unverified rather than claimed.
   - Verdicts record engine build, edition, platform, level, initial `SET` state, mode and case hash. Only
     `PARSEONLY` verdicts count; errors obtained by compiling (for example 4193, 4194, 4406 in grammar-kit's data)
     are context, not syntax.
4. **Oracle mechanics.**
   - CI replays committed verdicts on every pull request; verdicts depend on the case and the engine, not on the
     grammar.
   - A live engine (a SQL Server 2025 Linux container pinned by digest; LocalDB locally) runs only when cases, the
     runner, the profile or the classification change, and weekly.
   - The runner only parses: `PARSEONLY`, with no execution paths, a dedicated temporary database, and a control
     batch separate from the input batch. Infrastructure failures are reported as failures, never as rejections.
   - Tree errors are judged through the tree-sitter API (`has_error`, `is_missing`, full source range), not through
     the CLI summary.
   - Current practice (2026-11-22): Verify replays the committed verdicts on ready pull requests and pushes to `main`;
     the `Oracle engine` workflow runs pinned SQL Server 2017, 2019, 2022 and 2025 Linux containers on pull requests
     selected by its path filters, weekly and on manual dispatch; local measurements use LocalDB.
5. **Regression gates.** No case that parsed cleanly may gain `ERROR`/`MISSING`, and no fixed syntax negative may be
   accepted again. Aggregate agreement, per-distinct-source results and per-class results are reported side by side.
6. **Cost budget.** Every pull request reports `src/parser.c` bytes, `STATE_COUNT`, `LARGE_STATE_COUNT`, `SYMBOL_COUNT`,
   `PRODUCTION_ID_COUNT` and the inherited field-map entries against the `main` baseline.
   - Growth must be explained by the cells it adds.
   - More than 5 % growth warns, and more than 10 % needs the budget raised in the same pull request with the owner's
     approval.
   - Parse time is measured in alternating runs, and a median slowdown above 10 % is investigated.
   - Runtime cost is also bounded against a milestone (owner decision, 2026-11-16): `scripts/runtime-cost.mjs` compiles
     the milestone commit's parser and the current one with the same compiler in the same CI job, and compares the
     library size, the median time to parse every fixture and oracle case, and the peak memory of that parse. Each
     ratio must stay within `max_ratio` of `test/runtime-cost.json` (1.5x of its milestone: since 2.1.1 the release baseline `aa4287db`, #68; before that the 2.0.0 release baseline `d206c0a` after #62, the M3 end `4ff4c5f` under ADR-0005, and the M2 end `e8a398e`). Per-change growth
     is what the budget above limits; this bounds the sum. Passing the ratio needs a recorded decision and a new
     milestone, normally after a refactor that pays the growth back.
7. **grammar-kit patches.**
   - The patch chain is re-measured as an experiment and is not adopted wholesale.
   - Fixes land one defect class per pull request, re-implemented in this grammar with grammar-kit's reports and
     cases as evidence.
   - Wholesale adoption is considered only if every gate above passes with no node kind removed.
8. **Workflow.**
   - `main` is the only long-lived branch and stays green. Work happens on short topic branches from the latest
     `main`, merged by pull request with a merge commit (no squash or rebase: the imported history stays
     intact).
   - Commit pins are the release mechanism. Releases are tagged `vMAJOR.MINOR.PATCH` with a GitHub Release (ADR-0007; this replaced
     the earlier `fork-v` prefix).
   - Dependabot targets `main`. The tree-sitter CLI is excluded from automatic version updates because consumers
     regenerate with the same pinned version.
9. **Deliberate error tests inherited from 1.0.0.** `test/corpus/errors.txt` pins `SELECT 1 WHERE 1=1;` and
   `SELECT 1 GROUP BY 1;` as errors, while SQL Server accepts both (measured at levels 110 and 170 on 2026-11-15). They are rewritten as
   positive cases in the change that fixes the grammar, and the divergence is recorded in
   [`docs/divergence-from-1.0.md`](../divergence-from-1.0.md).
10. **`docs/accepted-gaps.md`** stays as the ledger, rewritten against engine verdicts. Each row carries a case ID,
    direction, profile and issue, and rows not yet measured are marked `UNVERIFIED`.
    Current practice (2026-11-22): the current oracle classifications live in `oracle/data/rejected-clean.json`, which
    the replay checks; `docs/accepted-gaps.md` keeps measured gaps, historical rounds and follow-up checks.

## Consequences

- The oracle and its gates come before grammar fixes, and fixes become measurable per case.
- Complete support will grow the parser. The budget makes each increase deliberate instead of forbidding it.
- `QUOTED_IDENTIFIER OFF` is supported by session-aware constraint checks (ADR-0006), including
  `tc_check_v2` in the WASM interface. Both settings share the same grammar tree; no session scanner was needed.
- Consumers move their pins deliberately. Behaviour changes arrive as separate, reviewed pin moves.
