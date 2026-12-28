#!/usr/bin/env node
'use strict';

// beads-version-check.test.js — the seen-version mark must never leave a git
// worktree looking edited, and an old mark is only removed when nothing else
// in the file changed.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const V = require('./beads-version-check.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'version-check-'));
const repo = path.join(root, 'repo'); const tree = path.join(root, 'tree');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const meta = (dir) => path.join(dir, '.beads', 'metadata.json');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
let failed = 0; let n = 0;
const test = (name, fn) => { n++; try { fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`not ok - ${name}\n  ${e.message}`); } };

fs.mkdirSync(path.join(repo, '.beads'), { recursive: true });
fs.writeFileSync(meta(repo), '{"backend":"dolt"}');
git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'chore: start'); git(repo, 'worktree', 'add', '-q', tree, '-b', 'w');

test('the mark is shared by worktrees and leaves both clean', () => {
  assert.strictEqual(path.resolve(V.statePathFor(tree)), path.resolve(V.statePathFor(repo)));
  assert.strictEqual(V.writeSeen(V.statePathFor(tree), '1.4.2'), true);
  assert.strictEqual(read(V.statePathFor(repo))[V.SEEN_KEY], '1.4.2');
  assert.strictEqual(git(tree, 'status', '--porcelain'), ''); assert.strictEqual(git(repo, 'status', '--porcelain'), '');
});
test('an old mark that is the only change is taken out', () => {
  fs.writeFileSync(meta(tree), JSON.stringify({ backend: 'dolt', [V.SEEN_KEY]: '1.4.0' }, null, 2) + '\n');
  assert.strictEqual(V.removeOldMark(tree, read(meta(tree))), true);
  assert.strictEqual(git(tree, 'status', '--porcelain'), '');
});
test('a file with another edit is left alone', () => {
  fs.writeFileSync(meta(tree), JSON.stringify({ backend: 'dolt', mine: 1, [V.SEEN_KEY]: '1.4.0' }));
  assert.strictEqual(V.removeOldMark(tree, read(meta(tree))), false);
  assert.strictEqual(read(meta(tree)).mine, 1);
});
test('a mark that git already tracks is left alone', () => {
  assert.strictEqual(V.onlyMarkDiffers({ a: 1, [V.SEEN_KEY]: '2' }, { a: 1, [V.SEEN_KEY]: '1' }), false);
});
try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a temp folder Windows still holds */ }
console.log(`${n - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
