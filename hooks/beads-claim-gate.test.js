#!/usr/bin/env node
'use strict';

// beads-claim-gate.test.js — unit tests for the pure helpers behind the claim
// gate. A parse regression either blocks commands that claim nothing or lets a
// plan-less claim through; a findings regression blocks chores or spikes.

const assert = require('assert');
const path = require('path');
const { parseClaims, blockingFindings, seededStubFindings, mergeFindings, blockMessage } = require('./beads-claim-gate.js');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
const CWD = path.resolve('/repo');

// ── parseClaims: what counts as a claim ─────────────────────────────────────
test('bd update <id> --claim is a claim', () => {
  const c = parseClaims('bd update cp-1 --claim', CWD);
  assert.strictEqual(c.length, 1);
  assert.deepStrictEqual(c[0].ids, ['cp-1']);
  assert.strictEqual(c[0].kind, 'update');
});

test('every spelling of --status in_progress is a claim', () => {
  for (const cmd of ['bd update cp-1 --status in_progress', 'bd update cp-1 --status=in_progress',
                     'bd update cp-1 -s in_progress', 'bd update --status in_progress cp-1']) {
    const c = parseClaims(cmd, CWD);
    assert.deepStrictEqual(c.length && c[0].ids, ['cp-1'], cmd);
  }
});

test('multiple ids and dotted/child ids are all gated', () => {
  const c = parseClaims('bd update mastra-chat-kit-j0p cp-9f2.7 --claim', CWD);
  assert.deepStrictEqual(c[0].ids, ['mastra-chat-kit-j0p', 'cp-9f2.7']);
});

test('non-claiming commands are not claims', () => {
  for (const cmd of ['bd update cp-1 --status closed', 'bd update cp-1 --design "x"',
                     'bd close cp-1', 'bd ready', 'bd ready --json', 'bd show cp-1',
                     'echo bd update cp-1 --claim', 'git commit -m "bd update cp-1 --claim"',
                     'bd update cp-1 --status open']) {
    assert.deepStrictEqual(parseClaims(cmd, CWD), [], cmd);
  }
});

test('a flag value is not mistaken for an id', () => {
  const c = parseClaims('bd update cp-1 --claim --actor some-agent --title "wire-up"', CWD);
  assert.deepStrictEqual(c[0].ids, ['cp-1']);
});

test('bd ready --claim is a claim that keeps its filters', () => {
  const c = parseClaims('bd ready --claim --json -l milestone:MVP', CWD);
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].kind, 'ready');
  assert.deepStrictEqual(c[0].readyArgs, ['-l', 'milestone:MVP']);
});

test('a claim later in a chained command is found, with the cd applied', () => {
  const c = parseClaims('cd ../other && bd update cp-2 --claim', CWD);
  assert.strictEqual(c.length, 1);
  assert.strictEqual(c[0].dir, path.resolve(CWD, '../other'));
});

test('-C picks the directory bd runs in', () => {
  const c = parseClaims('bd -C ../x update cp-3 --claim', CWD);
  assert.strictEqual(c[0].dir, path.resolve(CWD, '../x'));
  assert.deepStrictEqual(c[0].ids, ['cp-3']);
});

test('a claim inside a quoted string is not a claim', () => {
  assert.deepStrictEqual(parseClaims('bd create "run bd update cp-1 --claim && go" --type chore', CWD), []);
});

test('the command supplying --acceptance is recorded', () => {
  const c = parseClaims('bd update cp-1 --claim --acceptance "it works"', CWD);
  assert.strictEqual(c[0].supplies.acceptance, true);
});

// ── blockingFindings: what actually blocks ──────────────────────────────────
const lint = (results) => ({ total: results.length, issues: results.length, results });

test('a task missing Acceptance Criteria blocks', () => {
  const f = blockingFindings(lint([{ id: 'cp-1', type: 'task', missing: ['## Acceptance Criteria'] }]));
  assert.deepStrictEqual(f.map((x) => x.missing), [['Acceptance Criteria']]);
});

test('clean lint (results null, as bd prints for chores and unknown ids) does not block', () => {
  assert.deepStrictEqual(blockingFindings({ total: 0, issues: 0, results: null }), []);
  assert.deepStrictEqual(blockingFindings(null), []);
});

test('a spike is not blocked for Findings, only for Goal', () => {
  const f = blockingFindings(lint([{ id: 'cp-s', type: 'spike', missing: ['## Findings'] }]));
  assert.deepStrictEqual(f, []);
  const g = blockingFindings(lint([{ id: 'cp-s', type: 'spike', missing: ['## Goal', '## Findings'] }]));
  assert.deepStrictEqual(g[0].missing, ['Goal']);
});

test('--acceptance on the same command satisfies Acceptance / Success Criteria', () => {
  const f = blockingFindings(lint([
    { id: 'cp-1', type: 'task', missing: ['## Acceptance Criteria'] },
    { id: 'cp-e', type: 'epic', missing: ['## Success Criteria'] },
  ]), { acceptance: true });
  assert.deepStrictEqual(f, []);
});

test('a description carrying the heading satisfies it; a file/stdin description is trusted', () => {
  const miss = lint([{ id: 'cp-b', type: 'bug', missing: ['## Steps to Reproduce'] }]);
  assert.deepStrictEqual(blockingFindings(miss, { description: 'x\n## Steps to Reproduce\n1. go' }), []);
  assert.deepStrictEqual(blockingFindings(miss, { opaqueDescription: true }), []);
  assert.strictEqual(blockingFindings(miss, { description: 'no heading here' }).length, 1);
});

// ── seededStubFindings / mergeFindings ──────────────────────────────────────
const { SEEDED_ACCEPTANCE_PREFIX } = require('../scripts/lib/prd-seed-core.js');

test('an issue whose acceptance is still the seeded PRD line blocks, with Design named', () => {
  const f = seededStubFindings([{ id: 'cp-s', issue_type: 'task', acceptance_criteria: `${SEEDED_ACCEPTANCE_PREFIX}Core — x`, design: '' }]);
  assert.strictEqual(f.length, 1);
  assert.strictEqual(f[0].missing[0], 'Design');
});

test('an enriched issue (prefix gone) and a human-written acceptance do not block', () => {
  assert.deepStrictEqual(seededStubFindings([
    { id: 'cp-a', acceptance_criteria: 'tokens persist across sessions', design: '' },
    { id: 'cp-b', acceptance_criteria: '', design: '' },
  ]), []);
});

test('rewriting the acceptance on the claim command itself clears the seeded block', () => {
  const issues = [{ id: 'cp-s', acceptance_criteria: `${SEEDED_ACCEPTANCE_PREFIX}Core`, design: '' }];
  assert.deepStrictEqual(seededStubFindings(issues, { acceptance: true }), []);
});

test('mergeFindings reports each id once with the union of its gaps', () => {
  const m = mergeFindings([
    { id: 'cp-1', missing: ['Acceptance Criteria'] },
    { id: 'cp-1', missing: ['Design', 'Acceptance Criteria'] },
    { id: 'cp-2', missing: ['Goal'] },
  ]);
  assert.strictEqual(m.length, 2);
  assert.deepStrictEqual(m[0].missing, ['Acceptance Criteria', 'Design']);
});

// ── blockMessage ─────────────────────────────────────────────────────────────
test('the block message names the id, the gap and the exact fix command', () => {
  const m = blockMessage([{ id: 'cp-1', type: 'task', title: 'Stub', missing: ['Acceptance Criteria'] }]);
  assert.ok(m.includes('cp-1'));
  assert.ok(m.includes('Acceptance Criteria'));
  assert.ok(m.includes('bd update cp-1 --design'));
  assert.ok(m.includes('--acceptance'));
  assert.ok(m.includes('BRAYNEE_CLAIM_GATE=off'));
});

test('description-only sections are explained as headings', () => {
  const m = blockMessage([{ id: 'cp-b', type: 'bug', missing: ['Steps to Reproduce', 'Acceptance Criteria'] }]);
  assert.ok(m.includes('"## Steps to Reproduce"'));
});

// ── cp-hffh: execution metadata ─────────────────────────────────────────────
const { metadataFindings, oldMetadataNote, createMissingMetadata, REQUIRED_METADATA } = require('./beads-claim-gate.js');
const FULL = { execution_agent_type: 'worker', execution_suggested_model: 'sonnet', execution_reasoning_effort: 'medium', execution_mode: 'local' };

test('an issue missing metadata keys is blocked, naming each key', () => {
  const f = metadataFindings([{ id: 'cp-1', issue_type: 'chore', metadata: { execution_agent_type: 'explorer' } }]);
  assert.strictEqual(f.length, 1);
  assert.deepStrictEqual(f[0].missing, ['metadata execution_suggested_model', 'metadata execution_reasoning_effort', 'metadata execution_mode']);
});

test('an issue with all four keys passes, chores and epics alike', () => {
  assert.deepStrictEqual(metadataFindings([{ id: 'cp-1', issue_type: 'chore', metadata: FULL }, { id: 'cp-2', issue_type: 'epic', metadata: FULL }]), []);
});

test('an issue with no metadata at all lists all four keys', () => {
  const f = metadataFindings([{ id: 'cp-1', issue_type: 'task' }]);
  assert.strictEqual(f[0].missing.length, REQUIRED_METADATA.length);
});

test('keys the claiming command sets with --set-metadata count', () => {
  const cmd = 'bd update cp-1 --claim --set-metadata execution_agent_type=explorer --set-metadata execution_suggested_model=haiku --set-metadata=execution_reasoning_effort=low --set-metadata execution_mode=local';
  const c = parseClaims(cmd, CWD);
  assert.deepStrictEqual(metadataFindings([{ id: 'cp-1', metadata: {} }], c[0].supplies), []);
});

test('keys in a --metadata JSON on the claim count; a partial set still blocks the rest', () => {
  const c = parseClaims('bd update cp-1 --claim --metadata \'{"execution_agent_type":"explorer","execution_mode":"local"}\'', CWD);
  const f = metadataFindings([{ id: 'cp-1', metadata: {} }], c[0].supplies);
  assert.deepStrictEqual(f[0].missing, ['metadata execution_suggested_model', 'metadata execution_reasoning_effort']);
});

test('the block message tells how to set the missing keys', () => {
  const msg = blockMessage(metadataFindings([{ id: 'cp-1', issue_type: 'chore', metadata: {} }]));
  assert.ok(msg.includes('--set-metadata execution_agent_type=<value>'), msg);
  assert.ok(msg.includes('every issue needs the metadata'), msg);
  assert.ok(!msg.includes('## metadata'), msg);
  assert.ok(!msg.includes('--design'), msg);
});

test('bd create without metadata is reported; with all four it is not', () => {
  assert.deepStrictEqual(createMissingMetadata('bd create "X" --type chore'), REQUIRED_METADATA);
  const full = JSON.stringify(FULL);
  assert.deepStrictEqual(createMissingMetadata(`bd create "X" --type chore --metadata '${full}'`), []);
  assert.deepStrictEqual(createMissingMetadata('bd show cp-1'), []);
  assert.deepStrictEqual(createMissingMetadata('echo bd create x'), []);
});

// ── cp-m9x5: only the values the beads docs list ────────────────────────────
test('a value the docs do not list is refused, with the list in the message', () => {
  const f = metadataFindings([{ id: 'cp-1', metadata: { ...FULL, execution_mode: 'fast', execution_reasoning_effort: 'max' } }]);
  assert.deepStrictEqual(f[0].missing, ['metadata execution_reasoning_effort (not "max")', 'metadata execution_mode (not "fast")']);
  const msg = blockMessage(f);
  assert.ok(msg.includes('--set-metadata execution_mode=<value>'), msg);
  assert.ok(msg.includes('mode: local|delegated|staged'), msg);
});

test('a value the claiming command sets is checked too, and can repair a bad one', () => {
  const bad = parseClaims('bd update cp-1 --claim --set-metadata execution_mode=fast', CWD)[0].supplies;
  assert.strictEqual(metadataFindings([{ id: 'cp-1', metadata: FULL }], bad).length, 1);
  const good = parseClaims('bd update cp-1 --claim --set-metadata execution_mode=staged', CWD)[0].supplies;
  assert.deepStrictEqual(metadataFindings([{ id: 'cp-1', metadata: { ...FULL, execution_mode: 'fast' } }], good), []);
});

test('an old braynee value passes, with the command that replaces it', () => {
  const old = [{ id: 'cp-1', metadata: { ...FULL, execution_agent_type: 'general-purpose', execution_mode: 'review' } }];
  assert.deepStrictEqual(metadataFindings(old), []);
  assert.ok(oldMetadataNote(old).includes('bd update cp-1 --set-metadata execution_agent_type=worker --set-metadata execution_mode=local --add-label needs-review'));
  assert.strictEqual(oldMetadataNote([{ id: 'cp-1', metadata: FULL }]), '');
});

test('bd create with an old value is reported', () => {
  const md = JSON.stringify({ ...FULL, execution_mode: 'autonomous' });
  assert.deepStrictEqual(createMissingMetadata(`bd create "X" --metadata '${md}'`), ['execution_mode (not "autonomous")']);
});

// ── runner ───────────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
for (const { name, fn } of tests) {
  try { fn(); passed++; }
  catch (err) { console.error(`FAIL: ${name}\n  ${err.message}`); failed++; }
}
console.log(`beads-claim-gate: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
