#!/usr/bin/env node
'use strict';

// claim-calls.test.js — what a claim costs and says when bd is slow: how many bd
// calls each hook makes, no word about a remote that doesn't exist, and the note
// about old metadata values whichever bd call fails. Uses a stand-in bd, so it
// runs without one installed. cp-aek8.17.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const C = require('./claim-sync.js');

const META = { execution_agent_type: 'engineer', execution_suggested_model: 'opus', execution_reasoning_effort: 'high', execution_mode: 'local' };
const ISSUE = { id: 'lab-1', title: 'one', issue_type: 'task', status: 'open', acceptance_criteria: 'ok', metadata: META };
const GATE = { id: 'lab-g', title: 'Gate: human', issue_type: 'gate', await_type: 'human', status: 'open' };

// Stands in for bd: logs the call, fails the subcommands it was told to.
const FAKE_BD = `
const fs = require('fs'), path = require('path');
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'cfg.json'), 'utf8'));
const a = process.argv.slice(2);
while (a[0] && a[0].startsWith('--')) a.splice(0, a[0] === '--actor' ? 2 : 1);
const call = a[0] === 'dolt' ? a.slice(0, 2).join(' ') : a[0];
fs.appendFileSync(path.join(__dirname, 'calls.log'), call + '\\n');
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (cfg.hang.includes(call)) { wait(9000); process.exit(1); }
if (cfg.stuck.includes(call)) {
  // The first call waits for the database; one started after it does not.
  const log = fs.readFileSync(path.join(__dirname, 'calls.log'), 'utf8').split('\\n');
  if (log.filter((c) => c === call).length === 1) { wait(9000); process.exit(1); }
}
if (cfg.meet.includes(call)) {
  // Waits for the other call to start: only calls that overlap get past this.
  const other = cfg.meet.find((c) => c !== call);
  for (let i = 0; i < 100 && !fs.readFileSync(path.join(__dirname, 'calls.log'), 'utf8').split('\\n').includes(other); i++) wait(50);
  if (!fs.readFileSync(path.join(__dirname, 'calls.log'), 'utf8').split('\\n').includes(other)) process.exit(1);
}
if (cfg.fail.includes(call)) process.exit(1);
if (call === 'list') fs.writeSync(1, JSON.stringify(cfg.list));
else if (call === 'show') fs.writeSync(1, JSON.stringify(cfg.show));
else if (call === 'lint') fs.writeSync(1, '{"results":[]}');
else if (call === 'dolt remote') fs.writeSync(1, cfg.remote ? 'origin  file:///nowhere\\n' : 'No remotes configured.\\n');
`;

const made = [];
function repo({ remote = false, fail = [], hang = [], stuck = [], meet = [], list = [ISSUE], show = [ISSUE], mode = 'embedded' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-calls-'));
  made.push(dir);
  const state = path.join(dir, '.beads', 'embeddeddolt', 'lab', '.dolt');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(dir, '.beads', 'metadata.json'), JSON.stringify({ dolt_mode: mode, dolt_database: 'lab' }));
  fs.writeFileSync(path.join(state, 'repo_state.json'), JSON.stringify({ remotes: remote ? { origin: { url: 'file:///nowhere' } } : {} }));
  fs.writeFileSync(path.join(dir, 'cfg.json'), JSON.stringify({ remote, fail, hang, stuck, meet, list, show }));
  fs.writeFileSync(path.join(dir, 'fake-bd.js'), FAKE_BD);
  fs.writeFileSync(path.join(dir, 'bd.cmd'), `@"${process.execPath}" "${path.join(dir, 'fake-bd.js')}" %*\r\n`);
  fs.writeFileSync(path.join(dir, 'bd'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, 'fake-bd.js')}" "$@"\n`, { mode: 0o755 });
  return dir;
}

function run(file, dir, extra = {}) {
  const env = { ...process.env, BRAYNEE_CLAIM_GATE: '' };
  delete env.BEADS_DIR; delete env.BEADS_DB;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = dir + path.delimiter + env[key];
  fs.writeFileSync(path.join(dir, 'calls.log'), '');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', file)], { encoding: 'utf8', env, timeout: 20000, windowsHide: true,
    input: JSON.stringify({ session_id: dir, cwd: dir, tool_name: 'Bash', tool_input: { command: 'bd update lab-1 --claim' }, ...extra }) });
  return { ...r, calls: fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean) };
}
const before = (dir) => run('beads-claim-gate.js', dir);
// list and lint run together, so they are logged in either order.
const sorted = (calls) => [...calls.slice(0, 2).sort(), ...calls.slice(2)];
const after = (dir) => run('beads-claim-sync.js', dir, { hook_event_name: 'PostToolUse', tool_response: { stdout: '✓ Updated issue: lab-1' } });
const MINE = [{ ...ISSUE, status: 'in_progress' }];

let pass = 0; const fails = [];
const test = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };

// First, so the slow stand-ins have ended before the folders are deleted.
test('a bd that hangs is given up on, and the claim is told what was not checked', () => {
  const t = Date.now();
  const r = before(repo({ hang: ['list', 'lint'] }));
  const ms = Date.now() - t;
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /lab-1 was not checked for a plan, execution metadata or another session holding it, the owner's approval/);
  assert.ok(ms < 9_000, `took ${ms} ms`);
});
test('a read stuck waiting for the database is asked again, before and after the claim', () => {
  const dir = repo({ stuck: ['list', 'lint', 'show'], show: MINE });
  const t = Date.now();
  const r = before(dir);
  assert.match(r.stdout, /beads docs do not list/);
  assert.doesNotMatch(r.stdout, /did not answer/);
  assert.strictEqual(after(dir).stdout, '');
  assert.ok(Date.now() - t < 14_000, `took ${Date.now() - t} ms`);
});

test('without a remote, two bd calls before the claim and two after', () => {
  const dir = repo({ show: MINE });
  const r = before(dir);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(sorted(r.calls), ['lint', 'list']);
  assert.deepStrictEqual(after(dir).calls, ['show', 'update']);
});
test('with a remote, the issue is read again after the pull', () => {
  assert.deepStrictEqual(sorted(before(repo({ remote: true })).calls), ['lint', 'list', 'dolt pull', 'show']);
});
test('server mode asks bd for the remote once, and the second hook uses that answer', () => {
  const dir = repo({ mode: 'server', show: MINE });
  assert.deepStrictEqual(sorted(before(dir).calls), ['lint', 'list', 'dolt remote']);
  assert.deepStrictEqual(after(dir).calls, ['show', 'update']);
});

for (const fail of ['show', 'update']) {
  test(`no word about a remote when there is none and bd ${fail} fails`, () => {
    const { stdout } = after(repo({ fail: [fail], show: MINE }));
    assert.match(stdout, /could not check this claim/);
    assert.doesNotMatch(stdout, /remote|bd sync/);
  });
  test(`the remote is named when there is one and bd ${fail} fails`, () => {
    assert.match(after(repo({ remote: true, fail: [fail], show: MINE })).stdout, /could not confirm this claim on the Dolt remote/);
  });
}

for (const fail of [['list'], ['show'], ['lint'], ['list', 'lint']]) {
  test(`the old-value note shows when bd ${fail.join(' and ')} fails`, () => {
    const r = before(repo({ fail }));
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /execution metadata values the beads docs do not list/);
  });
}
test('the old-value note shows when the pull fails', () => {
  const { stdout } = before(repo({ remote: true, fail: ['dolt pull'] }));
  assert.match(stdout, /beads docs do not list/);
  assert.match(stdout, /could not get the latest issues/);
});

test('the two reads before a claim run together', () => {
  const r = before(repo({ meet: ['list', 'lint'] }));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /did not answer/);
});
test('a bd that answers with errors is left to speak for itself', () => {
  const r = before(repo({ fail: ['list', 'lint', 'show'] }));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, '');
});
test('an unknown issue is left to bd, without a note', () => {
  assert.strictEqual(before(repo({ list: [], fail: ['show'] })).stdout, '');
});

test('an issue list over 1 MB is still read', () => {
  const big = { id: 'lab-2', title: 'x'.repeat(1_200_000), issue_type: 'task', status: 'closed' };
  const held = { ...ISSUE, dependencies: [{ type: 'blocks', depends_on_id: 'lab-g' }] };
  const r = before(repo({ list: [big, held, GATE] }));
  assert.strictEqual(r.status, 2, r.stdout);
  assert.match(r.stderr, /waits for the owner/);
});
test('an issue another thread holds is refused without a second read', () => {
  const held = { ...ISSUE, status: 'in_progress', metadata: { ...META, execution_agent_type: 'worker', claim_token: 'tother' } };
  const r = before(repo({ list: [held] }));
  assert.strictEqual(r.status, 2, r.stdout);
  assert.match(r.stderr, /already being worked on/);
});

test('remoteFromFile answers only for an embedded database', () => {
  const sub = path.join(repo({ remote: true }), 'src'); fs.mkdirSync(sub);
  assert.strictEqual(C.remoteFromFile(sub), 'yes');
  assert.strictEqual(C.remoteFromFile(repo()), 'none');
  assert.strictEqual(C.remoteFromFile(repo({ mode: 'server' })), null);
  const redirected = repo(); fs.writeFileSync(path.join(redirected, '.beads', 'redirect'), '../x');
  assert.strictEqual(C.remoteFromFile(redirected), null);
  const inner = path.join(repo(), 'inner'); fs.mkdirSync(path.join(inner, '.git'), { recursive: true });
  assert.strictEqual(C.remoteFromFile(inner), null, 'another repo inside this one');
});

for (const d of made) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a temp folder Windows still holds */ }
for (const f of fails) console.log(`not ok - ${f}`);
console.log(`claim-calls: ${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
