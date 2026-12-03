# ADR-0009: Rust is the only binding

- Status: accepted (owner decision, 2026-12-03)
- Date: 2026-12-03
- Supersedes: [ADR-0008](ADR-0008-rust-consumers.md) decision 5, "the Node binding job (the binding files stay)"

## Context

ADR-0008 kept the binding templates in the tree but stopped testing the Node one. Every consumer is a Rust program
that depends on a release tag through `bindings/rust`. No Go, Node, Python, Swift or C consumer exists. The Go, C,
Python and Swift bindings were removed earlier; the untested Node addon and its build files remained.

## Decision

1. **Removed:** `binding.gyp` and `bindings/node/`.
2. **`package.json` stays** to pin `tree-sitter-cli` and to run lint and the scripts. It is not a package: no
   `main`, `types`, `files`, install script, native dependency or peer dependency. `tree-sitter.json` sets
   `bindings` to `rust: true` only.
3. **The package check** covers the crate package list only.
4. Rust remains the only binding. Another binding needs a consumer and a new decision.

## Consequences

- Nothing here builds a native Node addon, so install scripts are never needed except for the CLI binary.
- The Node binding is in the history up to v2.9.0.
