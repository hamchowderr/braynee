// How comms.py finds protonmail-cli and reads mail (test_mail_reader.py), and that no shipped code points into one
// person's home folder (the bug that made email work on a single laptop).

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..', '..');
let passed = 0; let failed = 0;
const test = (name, fn) => { try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}\n  ${e.message}`); } };

const py = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'import sys; sys.exit(sys.version_info < (3, 10))'], { windowsHide: true }).status === 0);
if (py) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comms-'));
  const home = path.join(tmp, 'home');
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(home); fs.mkdirSync(bin);
  const find = (env = {}) => {
    const r = spawnSync(py, ['-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(HERE)}); import mail_reader; print(json.dumps(mail_reader.protonmail_cmd()))`], {
      encoding: 'utf8', windowsHide: true,
      env: { ...process.env, PROTONMAIL_CLI: '', HOME: home, USERPROFILE: home, PYTHONDONTWRITEBYTECODE: '1', ...env },
    });
    assert.strictEqual(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  // Python itself must stay reachable, so the fake tool's folder goes first.
  const onPath = { PATH: bin + path.delimiter + process.env.PATH };
  const installed = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['protonmail-cli'], { windowsHide: true }).status === 0;

  test('not installed: no command, so the caller can say so', () => { if (!installed) assert.strictEqual(find(), null); });
  test('a source checkout in the home folder runs through node', () => {
    const cli = path.join(home, 'code', 'protonmail-cli', 'dist', 'cli.js');
    fs.mkdirSync(path.dirname(cli), { recursive: true }); fs.writeFileSync(cli, '');
    if (!installed) assert.deepStrictEqual(find(), ['node', cli]);
  });
  test('the npm command on PATH wins over a checkout', () => {
    const exe = path.join(bin, process.platform === 'win32' ? 'protonmail-cli.cmd' : 'protonmail-cli');
    fs.writeFileSync(exe, ''); fs.chmodSync(exe, 0o755);
    const cmd = find(onPath);
    assert.strictEqual(cmd.length, 1);
    assert.strictEqual(cmd[0].toLowerCase(), exe.toLowerCase());
  });
  test('PROTONMAIL_CLI wins, and a wrong one is not silently replaced', () => {
    const own = path.join(tmp, 'own.js'); fs.writeFileSync(own, '');
    assert.deepStrictEqual(find({ ...onPath, PROTONMAIL_CLI: own }), ['node', own]);
    assert.strictEqual(find({ ...onPath, PROTONMAIL_CLI: path.join(tmp, 'gone.js') }), null);
  });
  test('every mail provider, with sample replies', () => {
    const r = spawnSync(py, [path.join(HERE, 'test_mail_reader.py')], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    assert.strictEqual(r.status, 0, r.stderr || r.stdout);
  });
  test('without a mail tool, sync warns, still reads Slack and does not claim email', () => {
    fs.rmSync(path.join(home, 'code'), { recursive: true, force: true });
    const code = `
import sys; sys.path.insert(0, ${JSON.stringify(HERE)})
import comms
from datetime import date
from types import SimpleNamespace as N
comms.mail_reader.shutil.which = lambda *a: None
comms.slack_channels_for_client = lambda *a: [("C1", "general")]
comms.fetch_slack_messages_for_week = lambda *a: []
comms.group_slack_into_threads = lambda m: []
comms.summarise_week = lambda *a, **k: ""
comms.vault_write = lambda *a: None
client = N(name="Acme", folder_name="Acme", sources={"email_domains": ["example.com"]})
comms._sync_one_week(None, client, [], date(2026, 12, 7), date(2026, 12, 13), "2026-12", "W1")
`;
    const r = spawnSync(py, ['-c', code], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PROTONMAIL_CLI: '', HOME: home, USERPROFILE: home, PYTHONDONTWRITEBYTECODE: '1' } });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stderr, /email is skipped/);
    assert.match(r.stderr, /channels=\['slack'\]/);
  });
  fs.rmSync(tmp, { recursive: true, force: true });
} else console.log('python 3.10+ not found: lookup tests skipped');

test('no shipped code points into a person\'s home folder', () => {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f); continue; }
      if (!/\.(js|mjs|py|json|sh|ps1)$/.test(e.name) || /\.test\.m?js$|^test_/.test(e.name)) continue;
      fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
        if (/^\s*(\/\/|#|\*|\/\*)/.test(line)) return;
        if (/["'`][^"'`]*\b[A-Za-z]:[\\/]+Users[\\/]+\w+[\\/]/.test(line)) hits.push(`${path.relative(ROOT, f)}:${i + 1}`);
      });
    }
  };
  for (const d of ['hooks', 'scripts', 'skills']) walk(path.join(ROOT, d));
  assert.deepStrictEqual(hits, []);
});

console.log(`comms: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
