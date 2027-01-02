#!/usr/bin/env node
// code-repos.test.js — cp-aek8.16: every code repo gets beads and a backup,
// wherever it is kept, and nothing else does.
//
// Runs the real check-beads-init hook and beads-dr.mjs in child processes, with
// $HOME at a fixture and a fake `bd` on PATH that records its calls. Nothing in
// the fixture is called `code`. Pure Node + git. Exit 0 = pass, 1 = fail.

'use strict';

const assert = require('assert');
const { spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';
const HOOK = path.join(__dirname, '..', 'check-beads-init.js');
const SCRIPTS = path.join(__dirname, '..', '..', 'scripts');
const sandbox = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coderepos-')));

// ── fake bd ──────────────────────────────────────────────────────────────────
const bin = path.join(sandbox, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'fake-bd.js'), `
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2).join(' ');
fs.appendFileSync(process.env.FAKE_BD_LOG, process.cwd() + '\\t' + args + '\\n');
const dest = path.join('.beads', 'dest');
if (args === '--version') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_BD_SLOW) || 0);
const stop = (msg) => { console.error(msg); process.exit(1); };
if (args.startsWith('init ')) {
  fs.mkdirSync('.beads', { recursive: true });
  fs.appendFileSync('.gitignore', '.dolt/\\n');
  if (process.env.FAKE_BD === 'broken') stop('a warning\\nError: it broke');
  if (process.env.FAKE_BD === 'no-server' && args.includes('--external')) stop('Error: dial tcp 127.0.0.1:3308: connect: connection refused');
  fs.writeFileSync(path.join('.beads', 'config.yaml'), 'export:\\n    auto: true\\n');
} else if (args === 'backup status') {
  console.log(fs.existsSync(dest) ? 'Dolt Backup:\\n  Destination: ' + fs.readFileSync(dest, 'utf8') : 'No backup has been performed yet.');
} else if (args.startsWith('backup init ')) {
  fs.writeFileSync(dest, process.argv[4]);
}
`);
fs.writeFileSync(path.join(bin, 'bd'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, 'fake-bd.js')}" "$@"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'bd.cmd'), `@"${process.execPath}" "${path.join(bin, 'fake-bd.js')}" %*\r\n`);

// ── one machine per test ─────────────────────────────────────────────────────
let n = 0;
function machine(env = {}) {
  const home = path.join(sandbox, `m${++n}`);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const log = path.join(home, 'bd.log');
  const childEnv = { ...process.env, HOME: home, USERPROFILE: home, FAKE_BD_LOG: log, ...env };
  for (const k of Object.keys(childEnv)) {
    if (/^path$/i.test(k)) childEnv[k] = env.PATH || bin + path.delimiter + process.env[k];
    if (/^(?:BRAYNEE_PROJECTS_DIR|BEADS_CODE_DIR|BRAYNEE_VAULT)$/.test(k)) delete childEnv[k];
  }
  const m = {
    home,
    at: (...p) => path.join(home, ...p),
    write(rel, text = 'x') {
      const f = m.at(rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
      return f;
    },
    repo(rel, ...files) {
      fs.mkdirSync(m.at(rel), { recursive: true });
      execFileSync('git', ['init', '-q', m.at(rel)]);
      for (const f of files) m.write(path.join(rel, f));
      return m.at(rel);
    },
    hook(payload) {
      const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: home, ...payload }), encoding: 'utf8', env: childEnv, windowsHide: true });
      assert.strictEqual(r.status, 0, r.stderr);
      return r.stdout;
    },
    open: (dir) => m.hook({ hook_event_name: 'SessionStart', cwd: dir }),
    edit: (file, cwd = home) => m.hook({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file }, cwd }),
    bash: (command, cwd = home) => m.hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, cwd }),
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []),
    inits: () => m.calls().filter((c) => c.split('\t')[1].startsWith('init ')),
    listed: () => {
      const dir = m.at('.claude', 'braynee-repos');
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) : [];
    },
    script: (name, ...args) => spawnSync(process.execPath, [path.join(SCRIPTS, name), ...args], { encoding: 'utf8', env: childEnv, windowsHide: true }),
  };
  return m;
}
function hasBeads(m, repo) {
  assert.ok(fs.existsSync(path.join(repo, '.beads', 'config.yaml')), `${repo} has no beads`);
  const entry = m.listed().find((e) => e.path === repo);
  assert.ok(entry, `${repo} is not on the list`);
  assert.ok(fs.existsSync(entry.backup.replace('file://', '')), `${repo} has no backup folder`);
}
function untouched(m, dir) {
  assert.ok(!fs.existsSync(path.join(dir, '.beads')), `${dir} got beads`);
  assert.deepStrictEqual(m.listed(), []);
  assert.deepStrictEqual(m.inits(), []);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ── a code repo in any folder ────────────────────────────────────────────────
test('a session opened in a code repo sets it up, in any folder', () => {
  const m = machine();
  const repo = m.repo('Sites/shop', 'package.json');
  assert.match(m.open(repo), /Beads Initialized/);
  hasBeads(m, repo);
});

test('a bd that is slow to start is not reported missing', () => {
  const m = machine({ FAKE_BD_SLOW: '6000' });
  const repo = m.repo('Sites/shop', 'package.json');
  assert.doesNotMatch(m.open(repo), /Beads CLI Missing/);
  hasBeads(m, repo);
});

test('source files deep in the tree are enough, and a repo called workspace counts', () => {
  const m = machine();
  const repo = m.repo('workspace', 'README.md', 'tools/sync/main.py');
  m.open(repo);
  hasBeads(m, repo);
});

test('an edit from a session in a parent folder sets the repo up, once', () => {
  const m = machine();
  const repo = m.repo('projects/app', 'src/index.ts');
  m.repo('projects/other', 'index.js');
  const out = JSON.parse(m.edit(path.join(repo, 'src', 'index.ts'), m.at('projects')));
  assert.strictEqual(out.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(out.hookSpecificOutput.additionalContext, /`app` is a code repo without issue tracking/);
  hasBeads(m, repo);
  assert.ok(!fs.existsSync(m.at('projects/other/.beads')), 'a repo nobody worked on got beads');
  const before = m.calls().length;
  assert.strictEqual(m.edit(path.join(repo, 'src', 'index.ts'), m.at('projects')), '');
  assert.strictEqual(m.calls().length, before, 'a set-up repo must not cost a bd call per edit');
});

for (const command of ['cd app && git commit -m x', '(cd app && git commit -m x)', 'git -C app commit -m x']) {
  test(`a commit from a parent folder sets the repo up: ${command}`, () => {
    const m = machine();
    const repo = m.repo('projects/app', 'index.js');
    // Claude Code reports the folder the shell ended in.
    m.bash(command, command.startsWith('cd') ? repo : m.at('projects'));
    hasBeads(m, repo);
  });
}

test('a worktree sets up the main checkout', () => {
  const m = machine();
  const repo = m.repo('projects/app', 'index.js');
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
  git('add', '.'); git('commit', '-qm', 'x'); git('worktree', 'add', '-q', m.at('projects/app-fix'));
  m.edit(m.at('projects/app-fix/index.js'));
  hasBeads(m, repo);
  assert.ok(!fs.existsSync(m.at('projects/app-fix/.beads')));
});

test('a repo that already has beads but no backup gets one', () => {
  const m = machine();
  const repo = m.repo('projects/app', 'index.js', '.beads/config.yaml');
  m.edit(path.join(repo, 'index.js'));
  hasBeads(m, repo);
  assert.deepStrictEqual(m.inits(), []);
});

test('staged work is never swept into the commit bd init makes', () => {
  const m = machine();
  const repo = m.repo('projects/app', 'index.js');
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
  git('add', 'index.js');
  m.edit(path.join(repo, 'index.js')); m.open(repo);
  assert.deepStrictEqual(m.inits(), []);
  git('commit', '-qm', 'x');
  m.bash('git commit -m x', repo);
  hasBeads(m, repo);
});

// ── what gets nothing ────────────────────────────────────────────────────────
test('an Obsidian vault gets nothing, even git-backed and holding scripts', () => {
  const m = machine();
  const vault = m.repo('notes', 'package.json', '.obsidian/app.json');
  m.open(vault); m.edit(path.join(vault, 'package.json')); m.bash('git commit -m x', vault);
  untouched(m, vault);
});

test('a repo with only notes gets nothing', () => {
  const m = machine();
  const notes = m.repo('journal', 'README.md', '2027/january.md', '.github/check.js', 'node_modules/x/index.js');
  m.open(notes); m.edit(path.join(notes, 'README.md')); m.bash('git commit -m x', notes);
  untouched(m, notes);
});

test('a folder that is not a git repo gets nothing', () => {
  const m = machine();
  const file = m.write('scratch/package.json');
  m.open(path.dirname(file)); m.edit(file);
  untouched(m, path.dirname(file));
});

test('a repo that is only read gets nothing', () => {
  const m = machine();
  const repo = m.repo('clones/lib', 'index.js');
  m.bash('cd clones/lib && git log --oneline && grep commit index.js', repo);
  m.hook({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: path.join(repo, 'index.js') } });
  untouched(m, repo);
});

// ── when bd cannot do it ─────────────────────────────────────────────────────
test('a failed bd init leaves the repo as it was and is not repeated on the next edit', () => {
  const m = machine({ FAKE_BD: 'broken' });
  const repo = m.repo('projects/app', 'index.js');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n');
  assert.match(m.edit(path.join(repo, 'index.js')), /bd init.*Error: it broke/);
  assert.ok(!fs.existsSync(path.join(repo, '.beads')));
  assert.strictEqual(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'dist/\n');
  assert.strictEqual(m.edit(path.join(repo, 'index.js')), '');
  assert.strictEqual(m.inits().length, 1);
});

test('with no shared server running, bd is asked to start it', () => {
  const m = machine({ FAKE_BD: 'no-server' });
  const repo = m.repo('projects/app', 'index.js');
  m.edit(path.join(repo, 'index.js'));
  hasBeads(m, repo);
  assert.deepStrictEqual(m.inits().map((c) => c.includes('--external')), [true, false]);
  assert.strictEqual(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), '.dolt/\n');
});

// ── two repos with the same folder name ──────────────────────────────────────
test('two repos called app share neither a backup folder nor a database', () => {
  const m = machine();
  const one = m.repo('work/app', 'index.js');
  const two = m.repo('home/app', 'index.js');
  m.edit(path.join(one, 'index.js'));
  fs.mkdirSync(m.at('.beads/shared-server/dolt/app'), { recursive: true });   // what bd made for the first
  m.edit(path.join(two, 'index.js'));
  hasBeads(m, one); hasBeads(m, two);
  assert.strictEqual(new Set(m.listed().map((e) => e.backup)).size, 2);
  const prefixes = m.inits().map((c) => /-p "?([^" ]+)/.exec(c)[1]);
  assert.strictEqual(prefixes[0], 'app');
  assert.match(prefixes[1], /^app-[0-9a-f]{4}$/);
});

test('a folder name bd would refuse becomes a valid prefix', () => {
  const { prefixFor } = require('./beads-setup.js');
  const prefix = (name) => prefixFor(path.join(sandbox, name), sandbox);
  assert.strictEqual(prefix('my-app'), 'my-app');
  assert.strictEqual(prefix('My Shop (v2)'), 'My_Shop_v2');
  assert.strictEqual(prefix('site.io'), 'site_io');
  assert.strictEqual(prefix('$(touch x)'), 'touch_x');
  assert.strictEqual(prefix('2048'), 'p_2048');
  fs.mkdirSync(path.join(sandbox, '.beads/shared-server/dolt/taken_one'), { recursive: true });
  assert.match(prefix('taken-one'), /^taken-one-[0-9a-f]{4}$/);
  assert.strictEqual(prefix('日本'), 'project');
});

// ── the list is what the sweeps use ──────────────────────────────────────────
test('the daily backup, the PRD lookup and the dashboard find a repo outside ~/code', () => {
  const m = machine();
  const repo = m.repo('Sites/shop', 'index.js');
  m.edit(path.join(repo, 'index.js'));
  m.write('Sites/shop/.beads/issues.jsonl', '{"id":"shop-1","title":"x"}\n');
  const report = JSON.parse(m.script('beads-dr.mjs', '--sync', '--json').stdout);
  assert.deepStrictEqual(report.repos.map((r) => r.repo), [repo]);
  // The sweep runs bd without a shell, which cannot start the fake's .cmd.
  if (!WIN) {
    assert.match(report.repos[0].actions.join(), /^synced/);
    assert.ok(m.calls().includes(`${repo}\tbackup sync`));
  }
  const elsewhere = m.script('beads-dr.mjs', '--root', m.at('nowhere'), '--json');
  assert.deepStrictEqual(JSON.parse(elsewhere.stdout).repos, [], '--root limits the sweep to that folder');
  const out = spawnSync(process.execPath, ['-p', `require(${JSON.stringify(path.join(SCRIPTS, 'lib', 'projects-root.js'))}).projectRepoPath('shop')`],
    { encoding: 'utf8', env: { ...process.env, HOME: m.home, USERPROFILE: m.home, BRAYNEE_PROJECTS_DIR: '', BEADS_CODE_DIR: '' } });
  assert.strictEqual(out.stdout.trim(), repo);
  assert.match(m.script('beads-dashboard.js', '--output', m.at('board.html')).stdout, /Found 1 beads projects/);
});

test('a list file that is open elsewhere is tried again, and nothing is left behind', () => {
  const m = machine();
  const run = (refusals, more) => {
    const code = `const fs = require('fs'); const real = fs.renameSync; let calls = 0;
      fs.renameSync = (a, b) => { calls++; if (calls <= ${refusals}) throw Object.assign(new Error('refused'), { code: 'EPERM' }); return real(a, b); };
      const { rememberRepo, repoEntry } = require(${JSON.stringify(path.join(__dirname, 'code-repos.js'))});
      let error = ''; try { rememberRepo('app', ${JSON.stringify(more)}); } catch (e) { error = e.code; }
      console.log(JSON.stringify({ calls, error, backup: (repoEntry('app') || {}).backup }));`;
    const r = spawnSync(process.execPath, ['-e', code], { cwd: m.home, encoding: 'utf8', windowsHide: true, env: { ...process.env, HOME: m.home, USERPROFILE: m.home } });
    return JSON.parse(r.stdout || JSON.stringify({ stderr: r.stderr }));
  };
  const files = () => fs.readdirSync(m.at('.claude', 'braynee-repos'));
  assert.deepStrictEqual(run(2, { backup: 'one' }), { calls: 3, error: '', backup: 'one' });
  assert.deepStrictEqual(run(0, { backup: 'one' }), { calls: 0, error: '', backup: 'one' }, 'no change, no write');
  assert.deepStrictEqual(run(99, { backup: 'two' }), { calls: 10, error: 'EPERM', backup: 'one' });
  assert.strictEqual(files().length, 1, files().join());
});

// ── runner ───────────────────────────────────────────────────────────────────
let passed = 0, failed = 0;
for (const { name, fn } of tests) {
  try { fn(); passed++; }
  catch (err) { console.error(`FAIL: ${name}\n  ${err.message}`); failed++; }
}
try { fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp; the OS clears it */ }
console.log(`code-repos: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
