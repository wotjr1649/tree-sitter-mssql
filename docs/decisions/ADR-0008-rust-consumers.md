# ADR-0008: Rust consumers and a lighter CI

- Status: accepted (owner decision, 2026-12-02)
- Date: 2026-12-02
- Supersedes: [ADR-0005](ADR-0005-cgo-free-consumers.md) decisions 1 and 2; the WASM interface in the consequences of
  [ADR-0002](ADR-0002-verification-and-workflow.md); "WASM ABI and gate" in [ADR-0006](ADR-0006-quoted-identifier-session.md)

## Context

ADR-0005 delivered the grammar and the constraint layer to go-treesitter, a CGO-free Go library. It added a WASI
reactor build of `crates/tree-check` with its own ABI, toolchain pins mirrored from go-treesitter, and a parity gate
in Verify that compared the module with the native checker on every oracle and fixture input.

go-treesitter is now frozen at v1.0.0 on its old pins and takes no further pin moves. The consumers are the owner's
Rust programs. They use the `tree-sitter` crate 0.27 and depend on this repository by Git tag.

The repository had grown heavy to maintain:
- the WASM reactor, its pins and its parity gate;
- a Callgrind instruction-count workflow and a fixture throughput report;
- a Node binding job and a cache cleanup workflow;
- SQL Server container runs on every relevant pull request and weekly;
- an oracle replay in Node that drove the checker's CLI.

## Decision

1. **Consumers.**
   - Rust programs depend on release tags (`tree-sitter = "0.27"` plus a Git dependency on a tag; see the README's
     "Using from Rust").
   - The crate keeps the grammar name and the C symbol `tree_sitter_mssql`, which the original grammar's crate also
     exports. The README documents the clash and a dependency-graph guard instead of renaming.
   - Consumers that validate T-SQL depend on `crates/tree-check` from the same tag. Its `tree-sitter` requirement is
     `0.27`; its lockfile keeps CI on the pinned CLI's runtime.
2. **go-treesitter.**
   - It is frozen at v1.0.0 on its old pins, and nothing here serves it any more.
   - No WASM module, no pins mirrored from it, and no Go-side contract.
   - Releases of this repository are not checked against it.
3. **CI keeps the checks that protect the grammar.**
   - Generated parser:
     - the generated-file check (committed `src/` equals the pinned CLI's output, with no optimize-off pragmas);
     - the CLI, lockfile and ABI pins.
   - Tree contract: the node-kind snapshot and node-type compatibility, plus registries and identifier classes.
   - Tests:
     - lint and format;
     - `tree-sitter test`;
     - the fixture tree-check gate;
     - comment, case and whitespace mutation;
     - the grammar-kit query check.
   - Cost gates: parser cost and runtime cost (ADR-0005 §3 stays in force).
   - Cargo: `cargo test` of the grammar crate and tree-check on Linux, Windows and macOS.
   - Fuzzing of the parser, scanner and tree-check.
   - Cheap guards:
     - version agreement between `Cargo.toml`, `package.json` and `tree-sitter.json`;
     - package contents;
     - secret scanning, workflow linting and the PR title.
4. **The oracle replay is a Rust test.**
   - `crates/tree-check/tests/oracle_replay.rs` replaces `scripts/oracle-replay.mjs`. On the data at the change, both
     gave the same outcome for all 22,452 session/case pairs.
   - Case data, verdict files and the verdict generators (the ParseOnly and ScriptDomCheck runners) are unchanged.
   - The `Oracle engine` workflow, which regenerates verdicts on SQL Server 2017-2025 containers, runs on manual
     dispatch only.
5. **Removed:**
   - the tree-check WASM reactor, its ABI, pins, build and parity scripts, and `docs/constraint-wasm.md`;
   - the Node binding job (the binding files stay);
   - the parse benchmark workflow and its scripts, and the fixture throughput report;
   - the cache cleanup workflow.

## Consequences

- A constraint rule reaches consumers with the next tag; there is no module to rebuild and no parity gate.
- A pull request that changes the ParseOnly runner, the cases or the verdicts no longer starts the engine runs
  automatically: dispatch `Oracle engine` for it.
- Cargo fetches the full repository history for a Git dependency, so deleting files does not shrink what consumers
  download. This decision is about maintenance only.
- The removed scripts and documents remain in the history up to v2.8.0.
