#!/usr/bin/env node
'use strict';

// claim-sync.test.js — the rules that decide who holds an issue. The hooks with
// a real bd: the claim-*.test.js files beside this one.

const assert = require('assert');
const C = require('./claim-sync.js');
const { releasedFirst } = require('../beads-claim-gate.js');
const { idsFromOutput } = require('../beads-claim-sync.js');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const T1 = C.tokensFor({ session_id: 's1' });
const T2 = C.tokensFor({ session_id: 's2' });
const issue = (status, token) => ({ id: 'cp-1', title: 'A', status, metadata: token ? { claim_token: token } : {} });

test('the token hides the session id and can never read as a number', () => {
  assert.match(T1.own, /^t[0-9a-f]{12}$/);
  assert.notStrictEqual(T1.own, T2.own);
  assert.strictEqual(C.tokensFor({}), null);
});
test('a subagent may take over its main thread claim, not a sibling one', () => {
  const a = C.tokensFor({ session_id: 's1', agent_id: 'a' });
  const b = C.tokensFor({ session_id: 's1', agent_id: 'b' });
  assert.strictEqual(C.heldByOthers([issue('in_progress', T1.own)], a).length, 0);
  assert.strictEqual(C.heldByOthers([issue('in_progress', b.own)], a).length, 1);
});
test('only work in progress elsewhere is held', () => {
  assert.strictEqual(C.heldByOthers([issue('open', T2.own)], T1).length, 0);
  assert.strictEqual(C.heldByOthers([issue('in_progress', T1.own)], T1).length, 0);
  assert.strictEqual(C.heldByOthers([issue('in_progress', T2.own)], T1).length, 1);
  assert.strictEqual(C.heldByOthers([issue('in_progress')], T1).length, 1);
  assert.strictEqual(C.heldByOthers([issue('in_progress')], null).length, 0);
});
test('a claim is lost to a new foreign token, not to a leftover one', () => {
  assert.strictEqual(C.lostTo(issue('in_progress', T2.own), T1), true);
  assert.strictEqual(C.lostTo(issue('in_progress', T2.own), T1, T2.own), false);
  assert.strictEqual(C.lostTo(issue('in_progress', T1.own), T1), false);
  assert.strictEqual(C.lostTo(issue('closed', T1.own), T1), true);
});
test('unclaim before claim in one command is a takeover', () => {
  assert.strictEqual(releasedFirst('bd unclaim cp-1 --force && bd update cp-1 --claim', 'cp-1'), true);
  assert.strictEqual(releasedFirst('bd unclaim cp-2 --force && bd update cp-1 --claim', 'cp-1'), false);
  assert.strictEqual(releasedFirst('echo "bd unclaim cp-1" && bd update cp-1 --claim', 'cp-1'), false);
});
test('bd ready --claim: the id comes from its output', () => {
  assert.deepStrictEqual(idsFromOutput({ tool_response: { stdout: '✓ Claimed issue: cp-9 — A' } }), ['cp-9']);
  assert.deepStrictEqual(idsFromOutput({ tool_response: { stdout: '{"id": "cp-9"}' } }), ['cp-9']);
  assert.deepStrictEqual(idsFromOutput({}), []);
});

let failed = 0;
for (const t of tests) {
  try { t.fn(); console.log(`ok - ${t.name}`); } catch (e) { failed++; console.log(`not ok - ${t.name}\n  ${e.message}`); }
}
console.log(`${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
