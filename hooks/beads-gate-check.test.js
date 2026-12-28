#!/usr/bin/env node
'use strict';

// beads-gate-check.test.js — what the hook tells Claude about gates (cp-8d9). The
// sample lines are real `bd gate check` output (bd 1.4.2). The last tests run the
// hook itself against a stand-in `bd`, because every helper can pass while the
// message still never reaches Claude.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { parseCheck, waitingOnOwner, onlyNew, message, keyOf } = require('./beads-gate-check.js');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

const CHECK = `○ ga-gvg: pending - no PR number specified
⚠ ga-kuf: ESCALATE - PR 'Fix scope' was closed without merging
✓ ga-642: resolved - PR 'Add docs' was merged
✓ ga-mol-x.1: resolved - timer expired 9s ago

Checked 4 gates: 2 resolved, 1 escalated, 0 errors`;

test('parseCheck names what opened and what failed, and skips pending', () => {
  const r = parseCheck(CHECK);
  assert.deepStrictEqual(r.opened.map(e => e.id), ['ga-642', 'ga-mol-x.1']);
  assert.deepStrictEqual(r.failed, [{ id: 'ga-kuf', reason: "PR 'Fix scope' was closed without merging" }]);
});
test('parseCheck is empty for no output', () => {
  assert.deepStrictEqual(parseCheck(null), { opened: [], failed: [] });
});
test('waitingOnOwner needs a human gate to be the only blocker', () => {
  const gates = [{ id: 'g1', await_type: 'human' }, { id: 'g2', await_type: 'gh:pr' }];
  const blocked = [
    { id: 'a', title: 'Ship', blocked_by: ['g1'] },
    { id: 'b', title: 'Later', blocked_by: ['g1', 'a'] },
    { id: 'c', title: 'After PR', blocked_by: ['g2'] },
  ];
  assert.deepStrictEqual(waitingOnOwner(gates, blocked), [{ id: 'g1', reason: 'Ship [a]' }]);
});
test('onlyNew drops what was already said, and keeps a gate that fails after waiting', () => {
  const e = { id: 'g', reason: 'r' };
  assert.deepStrictEqual(onlyNew({ failed: [e] }, [keyOf('failed', e)]).failed, []);
  assert.deepStrictEqual(onlyNew({ failed: [e] }, [keyOf('waiting', e)]).failed, [e]);
});
test('message is empty when there is nothing to say', () => {
  assert.strictEqual(message({ opened: [], failed: [], waiting: [] }), '');
});

// ── the hook itself, with a stand-in bd ──────────────────────────────────────
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-check-'));
const repo = path.join(dir, 'repo'), bin = path.join(dir, 'bin'), home = path.join(dir, 'home');
for (const d of [path.join(repo, '.beads'), bin, home]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(repo, 'package.json'), '{}');
fs.writeFileSync(path.join(repo, '.beads', 'metadata.json'), '{}');
execFileSync('git', ['init', '-q'], { cwd: repo });
fs.writeFileSync(path.join(bin, 'bd.js'), `const a = process.argv.slice(2).join(' ');
if (a === 'gate list --json') console.log(JSON.stringify([{ id: 'ga-kuf', await_type: 'gh:pr', await_id: '1' }, { id: 'ga-h', await_type: 'human' }]));
else if (a === 'gate check') console.log(${JSON.stringify(CHECK)});
else if (a === 'blocked --json') console.log(JSON.stringify([{ id: 'ga-1', title: 'Go live', blocked_by: ['ga-h'] }]));`);
fs.writeFileSync(path.join(bin, 'bd.cmd'), '@node "%~dp0bd.js" %*\r\n');
fs.writeFileSync(path.join(bin, 'bd'), '#!/bin/sh\nexec node "$(dirname "$0")/bd.js" "$@"\n', { mode: 0o755 });

function fire(event, session) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: repo };
  const key = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  env[key] = bin + path.delimiter + env[key];
  delete env.MASTRA_HOOK_EVENT;
  const r = spawnSync(process.execPath, [path.join(__dirname, 'beads-gate-check.js')], {
    input: JSON.stringify({ hook_event_name: event, session_id: session, cwd: repo }), encoding: 'utf8', env, cwd: repo,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
}
test('Stop reports all three in the form Claude Code delivers', () => {
  const out = JSON.parse(fire('Stop', 's1')).hookSpecificOutput;
  assert.strictEqual(out.hookEventName, 'Stop');
  for (const part of ['closed without merging', 'Go live [ga-1]', 'ga-642']) assert.ok(out.additionalContext.includes(part), part);
});
test('Stop says it once per session, so a stuck gate cannot loop', () => {
  assert.strictEqual(fire('Stop', 's1'), '');
  assert.notStrictEqual(fire('Stop', 's2'), '');
});
test('SessionStart reports again, and the next Stop stays quiet', () => {
  assert.ok(JSON.parse(fire('SessionStart', 's3')).hookSpecificOutput.additionalContext.includes('Go live'));
  assert.ok(fire('SessionStart', 's3').includes('Go live'));
  assert.strictEqual(fire('Stop', 's3'), '');
});

// ── runner ───────────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
for (const { name, fn } of tests) {
  try { fn(); passed++; }
  catch (err) { console.error(`FAIL: ${name}\n  ${err.message}`); failed++; }
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`beads-gate-check: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
