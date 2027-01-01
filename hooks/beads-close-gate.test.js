#!/usr/bin/env node
'use strict';

// beads-close-gate.test.js — unit tests for the pure helpers behind the
// verify-before-close gate (cp-9f2.5). The gate's flag/block decision is driven
// by these, so a regression would either block every close or let an
// unverified close through silently.

const assert = require('assert');
const path = require('path');
const { missingProof, parseCloses, parseClose, hasVerifyEvidence, GATED_TYPES } = require('./beads-close-gate.js');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

// ── parseClose ───────────────────────────────────────────────────────────────
test('parseClose reads a single id', () => {
  const p = parseClose('bd close cp-9f2.7');
  assert.deepStrictEqual(p.ids, ['cp-9f2.7']);
  assert.strictEqual(p.force, false);
});

test('parseClose reads multiple ids + reason, and stops ids at the first flag', () => {
  const p = parseClose('bd close cp-1 cp-2 cp-wisp-q8r --reason "all tests green"');
  assert.deepStrictEqual(p.ids, ['cp-1', 'cp-2', 'cp-wisp-q8r']);
  assert.strictEqual(p.reason, 'all tests green');
});

test('parseClose does not pull ids out of the --reason text', () => {
  const p = parseClose('bd close cp-1 --reason "supersedes cp-2 and cp-3"');
  assert.deepStrictEqual(p.ids, ['cp-1']);
});

test('parseClose detects --force / -f', () => {
  assert.strictEqual(parseClose('bd close cp-1 --force').force, true);
  assert.strictEqual(parseClose('bd close cp-1 -f').force, true);
});

test('parseClose handles `bd update <id> --status closed`', () => {
  const p = parseClose('bd update cp-9 --status closed');
  assert.deepStrictEqual(p.ids, ['cp-9']);
});

test('parseClose returns null for a non-close command', () => {
  assert.strictEqual(parseClose('bd update cp-9 --claim'), null);
  assert.strictEqual(parseClose('bd ready'), null);
});

test('parseClose reads `bd done` and a reason with lines and escaped quotes', () => {
  assert.deepStrictEqual(parseClose('bd done cp-1').ids, ['cp-1']);
  assert.ok(hasVerifyEvidence(null, parseClose('bd close cp-1 --reason "Added \\"Send\\".\nVERIFY: npm test, 12 passed"').reason));
});

// ── hasVerifyEvidence ────────────────────────────────────────────────────────
test('hasVerifyEvidence accepts a VERIFY: or NO CHANGE: line in notes or reason', () => {
  assert.ok(hasVerifyEvidence({ notes: 'Started.\nVERIFY: self-test 246 passed, 0 failed' }, ''));
  assert.ok(hasVerifyEvidence({ notes: '' }, 'Merged #12. VERIFY: sent a test message, it arrived'));
  assert.ok(hasVerifyEvidence(null, 'NO CHANGE: duplicate of cp-12'));
});

test('hasVerifyEvidence refuses words that are not a record of a test', () => {
  for (const s of ['looks done', 'Not verified yet', 'could not verify', 'tests passed', 'all green',
                   'VERIFY:', 'VERIFY: ok', 'VERIFY: not tested yet, no time', 'VERIFY: pending the deploy',
                   'VERIFY: <what ran and what happened>', 'verify: later when deployed', 'NO CHANGE:']) {
    assert.ok(!hasVerifyEvidence({ notes: '' }, s), `should refuse: ${s}`);
    assert.ok(!hasVerifyEvidence({ notes: s }, ''), `should refuse in notes: ${s}`);
  }
});

test('hasVerifyEvidence takes a later good line after a bad one', () => {
  assert.ok(hasVerifyEvidence({ notes: 'VERIFY: pending\nVERIFY: opened the page, form sent' }, ''));
});

test('hasVerifyEvidence ignores acceptance_criteria (the plan, not evidence)', () => {
  // acceptance_criteria says "verified via self-test" but it is the PLAN — the
  // gate must not treat that as evidence, so an evidence-free close still flags.
  assert.ok(!hasVerifyEvidence({ notes: '', acceptance_criteria: 'verified via self-test' }, ''));
});

// ── proof ────────────────────────────────────────────────────────────────────
test('missingProof asks only for what the acceptance names', () => {
  const acc = 'Books a slot. Before and after are recorded (link_before, link_after).';
  assert.deepStrictEqual(missingProof({ acceptance_criteria: 'Books a slot' }), []);
  assert.deepStrictEqual(missingProof({ acceptance_criteria: acc }), ['link_before', 'link_after']);
  assert.deepStrictEqual(missingProof({ acceptance_criteria: acc, metadata: { link_before: 'a' } }), ['link_after']);
  assert.strictEqual(missingProof({ acceptance_criteria: acc, metadata: { link_before: 'a', link_after: 'a' } }).length, 1);
  assert.deepStrictEqual(missingProof({ acceptance_criteria: acc, metadata: { link_before: 'a', link_after: 'b' } }), []);
});

test('parseCloses finds a close after cd or in a chain', () => {
  const c = parseCloses('cd sub && bd close cp-1 --force; bd ready; bd update cp-2 --status closed', path.resolve('/r'));
  assert.deepStrictEqual(c.map((x) => [x.ids[0], x.dir]), [['cp-1', path.resolve('/r/sub')], ['cp-2', path.resolve('/r/sub')]]);
  assert.deepStrictEqual(parseCloses('echo "bd close cp-1"', '/r'), []);
});

test('parseCloses carries notes added earlier in the same command, per issue', () => {
  const [c] = parseCloses('bd update cp-1 --append-notes "VERIFY: npm test, 12 passed" && bd close cp-1 cp-2', path.resolve('/r'));
  assert.ok(hasVerifyEvidence(null, c.added['cp-1']));
  assert.strictEqual(c.added['cp-2'], undefined);
});

// ── the gate itself, with a stand-in bd ──────────────────────────────────────
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
function runGate(issue, command, mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'close-gate-'));
  try {
    fs.mkdirSync(path.join(dir, '.beads'));
    fs.writeFileSync(path.join(dir, 'issue.json'), JSON.stringify([issue]));
    fs.writeFileSync(path.join(dir, 'bd.cmd'), `@type "${path.join(dir, 'issue.json')}"\r\n`);
    fs.writeFileSync(path.join(dir, 'bd'), `#!/bin/sh\ncat "${path.join(dir, 'issue.json')}"\n`, { mode: 0o755 });
    const env = { ...process.env, BRAYNEE_CLOSE_GATE: mode || '' };
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = dir + path.delimiter + env[key];
    return spawnSync(process.execPath, [path.join(__dirname, 'beads-close-gate.js')], {
      input: JSON.stringify({ tool_input: { command }, cwd: dir }), encoding: 'utf8', env, cwd: dir,
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the gate blocks by default, says what to add, and lets proof through', () => {
  const issue = { id: 'cp-1', issue_type: 'feature', notes: '' };
  const no = runGate(issue, 'bd close cp-1 --reason "Not verified yet"');
  assert.strictEqual(no.status, 2);
  assert.match(no.stderr, /VERIFY: <what ran/);
  assert.strictEqual(runGate(issue, 'bd close cp-1 --reason "VERIFY: opened the page, form sent"').status, 0);
  assert.strictEqual(runGate(issue, 'bd update cp-1 --append-notes "VERIFY: opened the page, form sent" && bd close cp-1').status, 0);
  assert.strictEqual(runGate(issue, 'bd close cp-1 --force').status, 0);
});

test('the gate exempts chores and obeys warn and off', () => {
  assert.strictEqual(runGate({ id: 'cp-1', issue_type: 'chore' }, 'bd close cp-1').status, 0);
  const issue = { id: 'cp-1', issue_type: 'bug', notes: '' };
  const warn = runGate(issue, 'bd close cp-1', 'warn');
  assert.strictEqual(warn.status, 0);
  assert.match(warn.stdout, /no proof of testing/);
  const off = runGate(issue, 'bd close cp-1', 'off');
  assert.deepStrictEqual([off.status, off.stdout], [0, '']);
});

// ── GATED_TYPES ──────────────────────────────────────────────────────────────
test('GATED_TYPES covers code/build types, exempts epic/decision', () => {
  for (const t of ['feature', 'task', 'bug']) assert.ok(GATED_TYPES.has(t));
  for (const t of ['epic', 'decision', 'chore']) assert.ok(!GATED_TYPES.has(t));
});

// ── runner ───────────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
for (const { name, fn } of tests) {
  try { fn(); passed++; }
  catch (err) { console.error(`FAIL: ${name}\n  ${err.message}`); failed++; }
}
console.log(`beads-close-gate: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
