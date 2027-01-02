#!/usr/bin/env node
'use strict';

// beads-server-heal.test.js — unit tests for the pure helpers that drive the
// wedged/squatted Dolt-server heal (cp-6j5). The heal's kill path is gated on
// these, so a regression here would either miss a wedged server or risk killing
// the wrong process — both worth locking down.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const {
  parseStartError, isDbNotFound, pidLooksLikeDolt, pidOnPort, beadsLooksInitialized, bd, heal,
} = require('./beads-server-heal.js');

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

// ── parseStartError ──────────────────────────────────────────────────────────
test('parseStartError extracts port + PID from bd refusal', () => {
  const err = "cannot start dolt server on port 3308: port 3308 is in use by " +
    "another project's dolt server (PID 17864).";
  const r = parseStartError(err);
  assert.strictEqual(r.port, 3308);
  assert.strictEqual(r.pid, 17864);
  assert.strictEqual(r.isPortInUse, true);
});

test('parseStartError flags non-port-in-use errors', () => {
  const r = parseStartError('some other failure');
  assert.strictEqual(r.isPortInUse, false);
  assert.strictEqual(r.pid, null);
});

test('parseStartError tolerates empty/undefined', () => {
  const r = parseStartError(undefined);
  assert.strictEqual(r.port, null);
  assert.strictEqual(r.pid, null);
  assert.strictEqual(r.isPortInUse, false);
});

// ── isDbNotFound ─────────────────────────────────────────────────────────────
test('isDbNotFound matches the real not-found message', () => {
  assert.ok(isDbNotFound('Error: failed to open database: database "cp" not found on Dolt server'));
  assert.ok(isDbNotFound('database cp not found'));
});

test('isDbNotFound ignores unrelated errors', () => {
  assert.ok(!isDbNotFound('connection refused'));
  assert.ok(!isDbNotFound(''));
});

// ── pidLooksLikeDolt (injected runner — no real processes) ───────────────────
test('pidLooksLikeDolt true for a dolt process (win32 tasklist CSV)', () => {
  const runner = () => '"dolt.exe","17864","Console","1","112,000 K"';
  assert.ok(pidLooksLikeDolt(17864, runner, 'win32'));   // force the win32 parse path on any OS
});

test('pidLooksLikeDolt true for a dolt process (posix ps comm)', () => {
  const runner = () => 'dolt\n';
  assert.ok(pidLooksLikeDolt(17864, runner, 'linux'));   // force the posix parse path on any OS
});

test('pidLooksLikeDolt false for a non-dolt process', () => {
  const runner = () => '"node.exe","1234","Console","1","50,000 K"';
  assert.ok(!pidLooksLikeDolt(1234, runner, 'win32'));
});

test('pidLooksLikeDolt false when lookup throws (never kill the unknown)', () => {
  const runner = () => { throw new Error('no such pid'); };
  assert.ok(!pidLooksLikeDolt(9999, runner));
});

test('pidLooksLikeDolt false for a missing/zero pid', () => {
  assert.ok(!pidLooksLikeDolt(0));
  assert.ok(!pidLooksLikeDolt(null));
});

// ── pidOnPort (injected runner) ──────────────────────────────────────────────
test('pidOnPort parses the LISTENING PID', () => {
  if (process.platform === 'win32') {
    const runner = () =>
      '  TCP    127.0.0.1:3308   0.0.0.0:0   LISTENING   17864\n' +
      '  TCP    127.0.0.1:3308   127.0.0.1:5  TIME_WAIT   0\n';
    assert.strictEqual(pidOnPort(3308, runner), 17864);
  } else {
    const runner = () => '17864\n';
    assert.strictEqual(pidOnPort(3308, runner), 17864);
  }
});

test('pidOnPort returns null for no listener / no port', () => {
  assert.strictEqual(pidOnPort(0), null);
  assert.strictEqual(pidOnPort(3308, () => ''), null);
});

// ── beadsLooksInitialized (temp dirs) ────────────────────────────────────────
test('beadsLooksInitialized false for a bare marker .beads/', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-marker-'));
  fs.mkdirSync(path.join(root, '.beads'), { recursive: true });
  try { assert.ok(!beadsLooksInitialized(root)); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('beadsLooksInitialized true when metadata.json present', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-real-'));
  fs.mkdirSync(path.join(root, '.beads'), { recursive: true });
  fs.writeFileSync(path.join(root, '.beads', 'metadata.json'), '{}');
  try { assert.ok(beadsLooksInitialized(root)); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── heal: what it does for each answer bd can give (cp-aek8.19) ──────────────
// `answers`: bd's replies per command, used in order; the last one repeats.
function healWith(answers) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-run-'));
  const calls = [];
  const run = (args) => {
    calls.push(args);
    const list = answers[args];
    return { ok: false, late: false, out: '', err: '', ...(list.length > 1 ? list.shift() : list[0]) };
  };
  const write = process.stdout.write;
  let said = '';
  process.stdout.write = (t) => { said += t; return true; };
  // An empty home: heal() looks there for the shared server's port, and would stop
  // a real server it found.
  const home = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, { HOME: root, USERPROFILE: root });
  try { heal(root, run); } finally {
    process.stdout.write = write;
    for (const [k, v] of Object.entries(home)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(root, { recursive: true, force: true });
  }
  return { said, calls: calls.join(', ') };
}
const OK = { ok: true }, LATE = { late: true }, DEAD = { err: 'dial tcp 127.0.0.1:1: connection refused' };

test('a slow server is left alone, without a message', () => {
  assert.deepStrictEqual(healWith({ stats: [LATE] }), { said: '', calls: 'stats' });
});
test('a dead server is started again, and the session hears it', () => {
  const r = healWith({ stats: [DEAD, OK], 'dolt start': [OK] });
  assert.match(r.said, /# Beads server healed/);
  assert.strictEqual(r.calls, 'stats, dolt start, stats');
});
test('a start that is slow, or a slow check after it, is not a failure', () => {
  assert.strictEqual(healWith({ stats: [DEAD], 'dolt start': [LATE] }).said, '');
  assert.strictEqual(healWith({ stats: [DEAD, LATE], 'dolt start': [OK] }).said, '');
});
test('a server that cannot be started is still reported', () => {
  assert.match(healWith({ stats: [DEAD], 'dolt start': [{ err: 'dolt binary missing' }] }).said, /# Beads server unreachable[\s\S]*dolt binary missing/);
});
test('no message when bd says the database has no server', () => {
  const none = { err: 'Error: "bd dolt start" is not supported in embedded mode (no Dolt server)' };
  assert.strictEqual(healWith({ stats: [DEAD], 'dolt start': [none] }).said, '');
});

// ── the hook itself, with a stand-in bd ──────────────────────────────────────
function withBd(body, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-hook-'));
  const bin = path.join(root, 'bin'), repo = path.join(root, 'shop');
  fs.mkdirSync(bin); fs.mkdirSync(path.join(repo, '.beads'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), '{}');
  execFileSync('git', ['init', '-q', repo]);
  const script = path.join(bin, 'fake-bd.js'), calls = path.join(root, 'calls.log');
  fs.writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');\n${body}`);
  fs.writeFileSync(path.join(bin, 'bd.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  fs.writeFileSync(path.join(bin, 'bd'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  const env = { ...process.env, HOME: root, USERPROFILE: root };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = bin + path.delimiter + env[key];
  try { fn({ repo, env, key, calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '') }); }
  finally {
    // On Windows a stand-in that outlives its shell still holds the folder it runs
    // in. That is about this test's temp folder, not about the hook.
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left for the system's temp cleanup */ }
  }
}
const runHook = (repo, env) => spawnSync(process.execPath, [path.join(__dirname, 'beads-server-heal.js')],
  { encoding: 'utf8', env, input: JSON.stringify({ cwd: repo }), timeout: 30_000, windowsHide: true }).stdout;
const FAILS = "process.stderr.write('connection refused'); process.exit(1);";

test('a repo with a local database: bd is not even asked', () => withBd(FAILS, ({ repo, env, calls }) => {
  const beads = path.join(repo, '.beads');
  fs.writeFileSync(path.join(beads, 'metadata.json'), JSON.stringify({ dolt_mode: 'embedded', dolt_database: 'lab' }));
  fs.mkdirSync(path.join(beads, 'embeddeddolt', 'lab', '.dolt'), { recursive: true });
  fs.writeFileSync(path.join(beads, 'embeddeddolt', 'lab', '.dolt', 'repo_state.json'), '{}');
  assert.strictEqual(runHook(repo, env), '');
  assert.doesNotMatch(calls(), /stats|dolt/);
}));
test('a repo with a server: a broken one is reported', () => withBd(FAILS, ({ repo, env, calls }) => {
  fs.writeFileSync(path.join(repo, '.beads', 'metadata.json'), JSON.stringify({ dolt_mode: 'server', dolt_database: 'lab' }));
  assert.match(runHook(repo, env), /# Beads server unreachable/);
  assert.match(calls(), /stats[\s\S]*dolt start/);
}));
test('a bd cut off by the clock is late; one that fails is not', () => {
  withBd('setTimeout(() => {}, 2500);', ({ env, key }) => {
    const before = process.env[key];
    process.env[key] = env[key];
    try { assert.strictEqual(bd('stats', os.tmpdir(), 700).late, true); } finally { process.env[key] = before; }
  });
  assert.strictEqual(bd('no-such-command-at-all', os.tmpdir()).late, false);
});

// ── runner ───────────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
for (const { name, fn } of tests) {
  try { fn(); passed++; }
  catch (err) { console.error(`FAIL: ${name}\n  ${err.message}`); failed++; }
}
console.log(`beads-server-heal: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
