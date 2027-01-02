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
const SLOT = { id: 'lab-3', title: 'slot', status: 'in_progress', labels: ['gt:slot'] };

let pass = 0; const fails = [];
const test = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };

// First, so the slow stand-in has ended before the folders are deleted.
test('a bd that never answers: the session is told, within 10 seconds', () => {
  const r = start({ wait: { list: 11000, ready: 11000 } });
  assert.match(r.stdout, /did not answer in time, so the claimed and ready issues in `shop` are not shown/);
  assert.doesNotMatch(r.stdout, /No Ready Work|No Claimed Work/);
  assert.ok(r.ms < 10_500, `took ${r.ms} ms`);
});
test('the reads run together, so a slow bd still gives the list', () => {
  const r = start({ wait: { list: 2000, ready: 2000 }, list: [OPEN], ready: [OPEN] });
  assert.match(r.stdout, /Ready \(unblocked\) work:\n\n {2}\[lab-1\] \(P1\) one/);
  assert.ok(r.ms < 3900, `took ${r.ms} ms`);
  assert.strictEqual(r.calls.length, 2, r.calls.join('; '));
});
test('claimed work comes first, without waiting to hear what is ready', () => {
  const r = start({ list: [OPEN, MINE, SLOT], ready: [OPEN] });
  assert.match(r.stdout, /You have 1 claimed issue in `shop`:\n\n {2}\[lab-2\] two/);
  assert.match(r.stderr, /1 in progress · 1 open/);
});
test('a merge slot is not work', () => {
  assert.match(start({ list: [SLOT], ready: [{ ...SLOT, status: 'open' }] }).stdout, /No Ready Work/);
});
test('a bd that answers with an error is not a slow one', () => {
  assert.match(start({ fail: 'ready', list: [OPEN] }).stdout, /No Ready Work/);
});

for (const d of made) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a temp folder Windows still holds */ }
for (const f of fails) console.log(`not ok - ${f}`);
console.log(`beads-work-surface: ${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
