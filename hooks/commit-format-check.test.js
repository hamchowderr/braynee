#!/usr/bin/env node
'use strict';

// commit-format-check.test.js — cp-lcbs. In a linked worktree the hook read the
// issue list committed on the branch. That copy can predate the issue being
// worked on, so a commit citing a real id was blocked as untraceable. Runs the
// real hook against a real worktree. Exit 0 = pass, 1 = fail.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, 'commit-format-check.js');
let pass = 0;
const fails = [];
const ok = (name, cond, detail) => {
  if (cond) pass++;
  else fails.push(name + (detail ? ` — ${detail}` : ''));
};

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'braynee-lcbs-'));
try {
  const main = path.join(box, 'repo');
  const tree = path.join(box, 'tree');
  fs.mkdirSync(path.join(main, '.beads'), { recursive: true });
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: main, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  };
  const write = (rows) =>
    fs.writeFileSync(path.join(main, '.beads', 'issues.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const fire = (cwd, message) => spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: `git commit -m "${message}"` }, cwd }),
    encoding: 'utf8', timeout: 20000, windowsHide: true,
    env: { ...process.env, BRAYNEE_ALLOW_FREEFORM_COMMITS: '' },
  });

  git('init', '-q', '.');
  git('config', 'user.email', 'selftest@example.invalid');
  git('config', 'user.name', 'selftest');
  write([{ id: 'tt-old', status: 'in_progress' }]);
  git('add', '-f', '.beads/issues.jsonl');
  git('commit', '-q', '-m', 'chore: seed');
  git('worktree', 'add', '-q', '-b', 'work', tree);

  // Filed after the worktree's copy was committed; the old one has since closed.
  write([{ id: 'tt-old', status: 'closed' }, { id: 'tt-new.7', status: 'in_progress' }]);

  let r = fire(tree, 'feat: add login (tt-new.7)');
  ok('an issue newer than the worktree copy is accepted', r.status === 0, r.stderr);
  r = fire(tree, 'feat: add login (tt-new.8)');
  ok('a mistyped id is still blocked in a worktree', r.status === 2, `exit ${r.status}`);
  r = fire(tree, 'feat: add login');
  ok('a commit with no id is still blocked', r.status === 2, `exit ${r.status}`);
  ok('the block names the issue claimed now, not a closed one',
    /tt-new\.7/.test(r.stderr) && !/tt-old/.test(r.stderr), r.stderr);

  write([{ id: 'tt-old', status: 'closed' }]);
  r = fire(tree, 'feat: add login');
  ok('a claim only the old copy still shows does not block', r.status === 0, r.stderr);
} catch (e) {
  fails.push(`setup: ${e.message}`);
} finally {
  fs.rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

if (fails.length) {
  console.error(`commit-format-check.test.js: ${pass} passed, ${fails.length} FAILED`);
  for (const f of fails) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`commit-format-check.test.js: ${pass} passed, 0 failed`);
