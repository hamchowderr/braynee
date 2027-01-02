#!/usr/bin/env node
'use strict';

// claim-same.test.js — sessions in one database claiming ONE issue at the same
// instant: exactly one keeps it. cp-x6vp.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const C = require('./claim-sync.js');
const { makeBudget } = require('./time-budget.js');
const { haveBd, makeLab } = require('./claim-lab.js');

const session = (s) => C.tokensFor({ session_id: `${process.pid}-${s}` });

async function turns() {
  const id = `turn-${process.pid}`;
  let inside = 0, most = 0;
  const ran = await Promise.all(['a', 'b', 'c'].map((s) => C.inTurn([id], session(s), makeBudget(5_000), async () => {
    most = Math.max(most, ++inside);
    await new Promise((r) => setTimeout(r, 60));
    inside--;
    return s;
  })));
  assert.deepStrictEqual(ran, ['a', 'b', 'c']);
  assert.strictEqual(most, 1, 'one at a time');
  assert.ok(!fs.existsSync(C.turnFile(id)), 'the turn is given back');

  await assert.rejects(C.inTurn([id], session('a'), makeBudget(5_000), async () => { throw new Error('x'); }));
  assert.ok(!fs.existsSync(C.turnFile(id)), 'also after a crash');

  fs.writeFileSync(C.turnFile(id), 'other');
  assert.strictEqual(await C.inTurn([id], session('a'), makeBudget(900), async () => 'ran'), null, 'no turn, no run');
  assert.ok(fs.existsSync(C.turnFile(id)), "another session's turn is left alone");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(C.turnFile(id), old, old);
  assert.strictEqual(await C.inTurn([id], session('a'), makeBudget(5_000), async () => 'ran'), 'ran', 'a turn whose owner was killed ends');
}

async function race() {
  const lab = makeLab(['one'], { remote: false });
  try {
    const [id] = lab.ids;
    for (const s of ['s1', 's2', 's3']) assert.strictEqual(lab.pre(lab.a, s, id).status, 0);
    const out = lab.claim(lab.a, id);
    const said = await Promise.all(['s1', 's2', 's3'].map((s) => new Promise((resolve) => {
      const p = spawn(process.execPath, [path.join(__dirname, '..', 'beads-claim-sync.js')], { windowsHide: true, env: { ...process.env, BRAYNEE_CLAIM_GATE: '' } });
      let o = '';
      p.stdout.on('data', (d) => { o += d; });
      p.on('close', () => resolve(o));
      p.stdin.end(JSON.stringify({ session_id: `${path.dirname(lab.a)}${s}`, cwd: lab.a, tool_name: 'Bash', tool_input: { command: `bd update ${id} --claim` },
        hook_event_name: 'PostToolUse', tool_response: { stdout: out } }));
    })));
    assert.ok(said.filter((o) => o === '').length <= 1, `more than one holder: ${JSON.stringify(said)}`);
    assert.ok(said.some((o) => /another thread claimed/.test(o)), `nobody was told to stop: ${JSON.stringify(said)}`);
    assert.ok(lab.token(lab.a, id), 'the holder is recorded');
  } finally { lab.done(); }
}

(async () => {
  try {
    await turns();
    if (haveBd()) await race(); else console.log('bd not installed: race skipped');
    console.log('claim-same: passed');
  } catch (e) { console.log(`not ok - ${e.message}`); process.exitCode = 1; }
})();
