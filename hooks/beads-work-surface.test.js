#!/usr/bin/env node
'use strict';

// beads-work-surface.test.js — the list of open work at session start, also when
// bd is slow or never answers. Uses a stand-in bd. cp-aek8.18.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const FAKE_BD = `
const fs = require('fs'), path = require('path');
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'cfg.json'), 'utf8'));
const args = process.argv.slice(2), call = args[0];
fs.appendFileSync(path.join(__dirname, 'calls.log'), args.join(' ') + '\\n');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (cfg.wait || {})[call] || 0);
if (cfg.fail === call) process.exit(1);
fs.writeSync(1, JSON.stringify(cfg[call] || []));
`;
const made = [];
function start(cfg) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'work-surface-'));
  made.push(root);
  const bin = path.join(root, 'bin'), dir = path.join(root, 'shop');
  fs.mkdirSync(bin); fs.mkdirSync(path.join(dir, '.beads'), { recursive: true });
  execFileSync('git', ['init', '-q', dir]);
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, '.beads', 'config.yaml'), '');
  if (cfg.file) fs.writeFileSync(path.join(dir, '.beads', 'issues.jsonl'), cfg.file.map((i) => JSON.stringify({ _type: 'issue', ...i })).join('\n'));
  fs.writeFileSync(path.join(bin, 'cfg.json'), JSON.stringify(cfg));
  fs.writeFileSync(path.join(bin, 'fake-bd.js'), FAKE_BD);
  fs.writeFileSync(path.join(bin, 'bd.cmd'), `@"${process.execPath}" "${path.join(bin, 'fake-bd.js')}" %*\r\n`);
  fs.writeFileSync(path.join(bin, 'bd'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, 'fake-bd.js')}" "$@"\n`, { mode: 0o755 });
  // Its own home, so the hook's log and session notes stay out of the real one.
  const env = { ...process.env, HOME: root, USERPROFILE: root };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = bin + path.delimiter + env[key];
  const t = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, 'beads-work-surface.js')], { encoding: 'utf8', env, timeout: 30000, windowsHide: true,
    input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: dir }) });
  return { ...r, ms: Date.now() - t, calls: fs.existsSync(path.join(bin, 'calls.log')) ? fs.readFileSync(path.join(bin, 'calls.log'), 'utf8').trim().split('\n') : [] };
}
const OPEN = { id: 'lab-1', title: 'one', status: 'open', priority: 1 };
const MINE = { id: 'lab-2', title: 'two', status: 'in_progress', priority: 1 };
const WAITS = { id: 'lab-4', title: 'four', status: 'open', priority: 0, dependencies: [{ type: 'blocks', depends_on_id: 'lab-2' }] };
const DONE = { id: 'lab-5', title: 'five', status: 'closed' };
const SLOT = { id: 'lab-3', title: 'slot', status: 'in_progress', labels: ['gt:slot'] };

let pass = 0; const fails = [];
const test = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };

const SAVED = /from the copy saved \d{4}-\d\d-\d\d \d\d:\d\d\. Later changes are not in it/;
// First, so the slow stand-ins have ended before the folders are deleted.
test('a slow bd: the saved list is shown in time, with its age', () => {
  const r = start({ wait: { list: 11000 }, file: [OPEN, DONE] });
  assert.match(r.stdout, /Ready \(unblocked\) work:\n\n {2}\[lab-1\] \(P1\) one\n/);
  assert.match(r.stdout, SAVED);
  assert.ok(r.ms < 10_000, `took ${r.ms} ms`);
  assert.strictEqual(r.calls.length, 1, r.calls.join('; '));
});
test('a slow bd with claimed work in the saved list', () => {
  const r = start({ wait: { list: 7000 }, file: [OPEN, MINE] });
  assert.match(r.stdout, /\[lab-2\] two/);
  assert.match(r.stdout, SAVED);
});
test('a slow bd and no saved list: the session is told', () => {
  const r = start({ wait: { list: 7000 } });
  assert.match(r.stdout, /Work Not Listed[\s\S]*run `bd list --status in_progress` and `bd ready`/);
  assert.doesNotMatch(r.stdout, /No Ready Work|No Claimed Work/);
});
test('a bd that fails: the saved list, or the session is told', () => {
  assert.match(start({ fail: 'list', file: [OPEN] }).stdout, /\[lab-1\][\s\S]*copy saved/);
  assert.match(start({ fail: 'list' }).stdout, /Work Not Listed/);
});
test('bd answers: its list wins over the saved one, without a note on age', () => {
  const r = start({ list: [OPEN], file: [OPEN, MINE] });
  assert.match(r.stdout, /No Claimed Work/);
  assert.doesNotMatch(r.stdout, /copy saved/);
  assert.match(r.stderr, /0 in progress · 1 ready · 1 open/);
  assert.strictEqual(r.calls.length, 1, r.calls.join('; '));
});
test('claimed work comes first', () => {
  const r = start({ list: [OPEN, MINE, SLOT] });
  assert.match(r.stdout, /You have 1 claimed issue in `shop`:\n\n {2}\[lab-2\] two/);
  assert.match(r.stderr, /1 in progress · 1 open/);
});
test('an issue behind unfinished work is not offered', () => {
  const r = start({ list: [OPEN, WAITS, { ...MINE, status: 'blocked' }] });
  assert.match(r.stdout, /\[lab-1\]/);
  assert.doesNotMatch(r.stdout, /lab-4/);
});
test('a merge slot is not work, and neither is an empty list', () => {
  assert.match(start({ list: [{ ...SLOT, status: 'open' }] }).stdout, /No Ready Work/);
  assert.match(start({ list: [] }).stdout, /No Ready Work/);
});

for (const d of made) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a temp folder Windows still holds */ }
for (const f of fails) console.log(`not ok - ${f}`);
console.log(`beads-work-surface: ${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
