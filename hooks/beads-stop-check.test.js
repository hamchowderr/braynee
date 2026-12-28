#!/usr/bin/env node
'use strict';

// beads-stop-check.test.js — the reminder at the end of a turn, with a real bd
// and the real claim hooks, called the way Claude Code calls them.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { haveBd, makeLab } = require('./lib/claim-lab.js');
const { tokensFor } = require('./lib/claim-sync.js');
const { saveClaims } = require('./lib/landing.js');

if (!haveBd()) { console.log('bd not installed: skipped'); process.exit(0); }
const lab = makeLab(['one'], { remote: false });
const { a, sh } = lab;
const transcript = path.join(a, 'transcript.jsonl');
let n = 0;
let code = 0;

const ran = (command) => {
  const id = `t${n++}`;
  fs.appendFileSync(transcript, `${JSON.stringify({ message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } })}\n${
    JSON.stringify({ message: { content: [{ type: 'tool_result', tool_use_id: id }] } })}\n`);
};
const hook = (file, input) => spawnSync(process.execPath, [path.join(__dirname, file)], {
  encoding: 'utf8', timeout: 20000, windowsHide: true, env: { ...process.env, BRAYNEE_CLAIM_GATE: '', BRAYNEE_LANDING_CHECK: '' },
  input: JSON.stringify({ session_id: `${a}s1`, cwd: a, transcript_path: transcript, ...input }),
});
const stop = (extra) => { const r = hook('beads-stop-check.js', { hook_event_name: 'Stop', ...extra }); assert.strictEqual(r.status, 0, r.stderr); return r.stdout; };
const claim = (id, then = '') => {
  const command = `bd update ${id} --claim${then}`;
  const r = hook('beads-claim-sync.js', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: lab.claim(a, id) } });
  assert.strictEqual(r.stdout, '', r.stdout);
};

try {
  const [one] = lab.ids;
  ran('git push'); // before the claim: not about this issue
  assert.strictEqual(stop(), '', 'nothing claimed');
  claim(one);
  assert.strictEqual(stop(), '', 'claimed, nothing shipped');

  ran('gh pr create --fill');
  assert.strictEqual(stop({ stop_hook_active: true }), '', 'already continuing');
  assert.strictEqual(stop({ session_id: 'another thread' }), '', 'another thread');
  const out = JSON.parse(stop()).hookSpecificOutput;
  assert.strictEqual(out.hookEventName, 'Stop');
  assert.ok(out.additionalContext.includes(`${one} "one"`), out.additionalContext);
  ran('git push');
  assert.strictEqual(stop(), '', 'only once');

  claim(one, ' && git push'); // in one command
  assert.ok(stop().includes(one), 'claimed and pushed together');

  claim(one);
  ran('git push');
  sh(`bd --actor claude --sandbox close ${one} --reason done`, a);
  assert.strictEqual(stop(), '', 'closed');
  console.log('beads-stop-check: passed');
} catch (e) { code = 1; console.log(`not ok - ${e.message}`); } finally { saveClaims(tokensFor({ session_id: `${a}s1` }), {}); lab.done(); }
process.exit(code);
