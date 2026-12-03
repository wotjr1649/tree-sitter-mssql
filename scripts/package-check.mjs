import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0'));
const common = [
  'LICENSE',
  'README.md',
  'src/parser.c',
  'src/scanner.c',
  'queries/highlights.scm',
  'queries/indents.scm',
  'queries/injections.scm',
  'queries/locals.scm',
  'queries/tags.scm',
];

function check(paths, required, prefix = '', generated = []) {
  const files = paths.map((path) => path.replaceAll('\\', '/'));
  for (const path of required) {
    assert(files.includes(path), `Package is missing ${prefix}${path}`);
  }
  for (const path of files) {
    assert(
      !/(^|\/)(\.git|\.worktrees|node_modules|target)(\/|$)/.test(path),
      `Forbidden package path: ${path}`,
    );
    assert(
      generated.includes(path) || tracked.has(prefix + path),
      `Untracked package path: ${prefix}${path}`,
    );
  }
  console.log(`Validated ${files.length} package entries (${prefix || 'grammar'}).`);
}

const files = execFileSync(
  'cargo',
  ['package', '-p', 'tree-sitter-mssql', '--list', '--allow-dirty'],
  { encoding: 'utf8' },
)
  .trim()
  .split(/\r?\n/);
check(files, [...common, 'bindings/rust/lib.rs', 'bindings/rust/build.rs'], '', [
  'Cargo.toml',
  'Cargo.toml.orig',
  'Cargo.lock',
  '.cargo_vcs_info.json',
]);
