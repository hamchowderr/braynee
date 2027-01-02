// vault-deletion-log.test.mjs — cp-69y, cp-ejkq.
//
// The vault pre-commit check warns about risky deletions and must leave the
// vault untouched: no changelog note, no other file.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vault-deletion-log.mjs');
let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) {
    pass++;
  } else {
    fail++;
    console.error(`  FAIL: ${label}${detail ? `\n        ${detail}` : ''}`);
  }
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'braynee-deletion-'));
const git = (args) => execFileSync('git', args, { cwd: sandbox, encoding: 'utf8', stdio: 'pipe' });
const run = () => spawnSync(process.execPath, [script], { cwd: sandbox, encoding: 'utf8' });

try {
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'test']);
  const notes = ['Linked', 'A', 'B', 'C', 'D', 'Alone'];
  for (const n of notes) fs.writeFileSync(path.join(sandbox, `${n}.md`), `${n}\n`);
  fs.writeFileSync(path.join(sandbox, 'Referrer.md'), 'see [[Linked]]\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'seed']);

  git(['rm', '-q', 'Alone.md']);
  let r = run();
  ok('one unlinked deletion is silent', r.status === 0 && r.stderr === '', r.stderr);

  git(['rm', '-q', 'Linked.md']);
  r = run();
  ok('a deleted note with inbound links warns', r.status === 0 && /Linked\.md \(1 inbound\)/.test(r.stderr), r.stderr);

  git(['rm', '-q', 'A.md', 'B.md', 'C.md', 'D.md']);
  r = run();
  ok('a bulk deletion warns and lists the files', r.status === 0 && /6 vault files staged for DELETION/.test(r.stderr) && /- D\.md/.test(r.stderr), r.stderr);
  ok('the warning says how to recover a file', /git checkout/.test(r.stderr), r.stderr);

  const left = fs.readdirSync(sandbox).filter((f) => f !== '.git');
  ok('nothing is written to the vault', left.length === 1 && left[0] === 'Referrer.md', left.join(', '));
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}

console.log(`vault-deletion-log: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
