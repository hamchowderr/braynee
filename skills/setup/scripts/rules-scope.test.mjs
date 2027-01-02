#!/usr/bin/env node
// rules-scope.test.mjs — cp-aek8.16: the beads and commit rules load for code
// files in any folder, and an installed copy with the old `**/code/**` scope is
// moved over without losing the user's text. Exit 0 = pass, 1 = fail.

import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const { EXACT_MANIFESTS } = require(path.join(ROOT, 'hooks', 'lib', 'is-code-context.js'));
const { REPO_EXTS } = require(path.join(ROOT, 'hooks', 'lib', 'code-repos.js'));
const TEMPLATES = path.join(ROOT, 'skills', 'setup', 'rules-templates');
const RULES = ['beads-conventions.md', 'commit-pr-conventions.md'];
const scopeOf = (text) => /^---\r?\n(paths:[\s\S]*?)---/.exec(text)[1];

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (err) { console.error(`FAIL: ${name}\n  ${err.message}`); failed++; }
}

for (const rule of RULES) {
  test(`${rule} loads for every project file and source file, and for no notes`, () => {
    const globs = [...scopeOf(fs.readFileSync(path.join(TEMPLATES, rule), 'utf8')).matchAll(/- "(.+)"/g)].map((m) => m[1]);
    const all = new Set(globs.flatMap((g) => {
      const m = /^(.*)\{(.+)\}(.*)$/.exec(g);
      return m ? m[2].split(',').map((x) => m[1] + x + m[3]) : [g];
    }));
    const missing = [...EXACT_MANIFESTS, '.csproj', '.sln', ...REPO_EXTS]
      .filter((f) => !all.has(`**/${f}`) && !all.has(`**/*${path.extname(f) || f}`) && !all.has(`**/*${f}`));
    assert.deepStrictEqual(missing, []);
    assert.ok(!all.has('**/*.md') && !all.has('**'));
    assert.ok(!globs.some((g) => g.includes('code/')));
  });
}

test('rules --yes moves the old scope and keeps what the user wrote', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rulescope-'));
  const dir = path.join(home, '.claude', 'rules');
  fs.mkdirSync(dir, { recursive: true });
  const own = '---\npaths:\n  - "**/mine/**"\n---\n# Mine\n';
  fs.writeFileSync(path.join(dir, RULES[0]), '---\r\npaths:\r\n  - "**/code/**"\r\n---\r\n\r\n# My own words\r\n');
  fs.writeFileSync(path.join(dir, RULES[1]), own);
  const run = (...args) => ['python3', 'python']
    .map((py) => spawnSync(py, [path.join(import.meta.dirname, 'settings-writer.py'), 'rules', ...args],
      { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, PYTHONIOENCODING: 'utf-8' } }))
    .find((r) => r.status === 0);
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');

  assert.match(run().stdout, /beads-conventions\.md — would load for code files in any folder/);
  assert.match(read(RULES[0]), /\*\*\/code\/\*\*/, 'a dry run must not write');
  run('--yes');
  assert.strictEqual(scopeOf(read(RULES[0])), scopeOf(fs.readFileSync(path.join(TEMPLATES, RULES[0]), 'utf8')));
  assert.ok(read(RULES[0]).endsWith('# My own words\r\n'));
  assert.strictEqual(read(RULES[1]), own, 'a scope the user chose stays');
  fs.rmSync(home, { recursive: true, force: true });
});

console.log(`rules-scope: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
