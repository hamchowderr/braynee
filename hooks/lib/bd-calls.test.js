#!/usr/bin/env node
// bd-calls.test.js — cp-u84r, cp-5qhf.
//
// PostToolUse hooks must recognise a bd call after beads-actor-sign rewrote it,
// and act on the repo it ran in rather than the session's. Unit checks first,
// then the real hooks run against two temp repos.
//
// Pure Node, no deps, cross-platform. Exit 0 = pass, 1 = fail.

'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { bdCalls, statusChange } = require('./bd-calls.js');
const { BRANCH_TYPES, branchTypeFor } = require('./branch-types.js');

let pass = 0;
const fails = [];
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++; else fails.push(`${name}: got ${g}, want ${w}`);
};

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bdcalls-')));
const A = path.join(root, 'a'), B = path.join(root, 'b');
const sh = (p) => p.replace(/\\/g, '/');
const git = (dir, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
  { cwd: dir, encoding: 'utf8', windowsHide: true }).stdout.trim();

try {
  for (const d of [A, B]) {
    fs.mkdirSync(path.join(d, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(d, '.beads'));
    fs.writeFileSync(path.join(d, '.claude', 'braynee.local.md'), '---\nbeads_claim_auto_branch: true\n---\n');
    git(d, 'init', '-q', '-b', 'main');
    git(d, 'commit', '-q', '--allow-empty', '-m', 'init');
  }

  // ── where a bd call ran ────────────────────────────────────────────────────
  const dirOf = (cmd, tool) => (bdCalls(cmd, A, tool)[0] || {}).dir;
  eq('no cd: the payload cwd', dirOf('bd --actor claude close x-1'), A);
  eq('an absolute cd', dirOf(`cd "${sh(B)}" && bd close x-1`), B);
  eq('an absolute cd in a subshell', dirOf(`(cd "${sh(B)}" && bd close x-1)`), B);
  eq('an absolute -C', dirOf(`bd -C "${sh(B)}" close x-1`), B);
  eq('a relative cd is not applied twice', dirOf('cd .. && bd close x-1'), A);
  eq('PowerShell', dirOf(`Set-Location "${B}"; bd close x-1`, 'PowerShell'), B);
  eq('quoted bd is not a call', bdCalls('echo "bd close x-1"', A).length, 0);

  const change = (cmd) => bdCalls(cmd, A).map((c) => statusChange(c.args))[0];
  eq('flags before the id', change('bd --actor claude update --claim x-1'), { issueId: 'x-1', newStatus: 'in_progress' });
  eq('a closing paren is not part of the call', change(`(cd "${sh(B)}" && bd update x-1 --claim)`), { issueId: 'x-1', newStatus: 'in_progress' });
  eq('a list is no change', change('bd list --status closed'), null);

  // ── branch prefixes ────────────────────────────────────────────────────────
  const types = ['bug', 'feature', 'epic', 'task', 'chore', 'decision', 'unknown'].map((t) => branchTypeFor({ issue_type: t }));
  eq('issue types', types, ['fix', 'feat', 'feat', 'chore', 'chore', 'docs', 'feat']);
  eq('a label names the type', branchTypeFor({ issue_type: 'task', labels: ['area:ui', 'docs'] }), 'docs');
  eq('every prefix is an accepted one', types.every((t) => BRANCH_TYPES.includes(t)), true);

  // ── the real hooks ─────────────────────────────────────────────────────────
  const home = path.join(root, 'home'), bin = path.join(root, 'bin');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(bin);
  const shown = JSON.stringify([{ id: 'x-1', title: 'Tidy up', issue_type: 'chore' }]);
  fs.writeFileSync(path.join(bin, 'bd'), `#!/bin/sh\necho '${shown}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'bd.cmd'), `@echo ${shown}\r\n`);
  const PATH_KEY = Object.keys(process.env).find((k) => /^path$/i.test(k)) || 'PATH';
  const run = (hook, command, stdout) => spawnSync(process.execPath, [path.join(__dirname, '..', hook)], {
    input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout, stderr: '' }, cwd: A }),
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HOME: home, USERPROFILE: home, [PATH_KEY]: bin + path.delimiter + process.env[PATH_KEY] },
  });
  const claim = `(cd "${sh(B)}" && bd --actor claude update x-1 --claim)`;

  run('beads-claim-to-branch.js', claim, 'Error: issue x-1 is already claimed');
  eq('a failed claim makes no branch', git(B, 'branch', '--show-current'), 'main');
  run('beads-claim-to-branch.js', claim, '✓ Updated issue: x-1 — Tidy up');
  eq('a claim branches the repo it ran in, by issue type', git(B, 'branch', '--show-current'), 'chore/x-1-tidy-up');
  eq('and not the session repo', git(A, 'branch', '--show-current'), 'main');

  run('commit-cadence-nudge.js', `(cd "${sh(B)}" && bd --actor claude close x-1)`, '✓ Closed x-1');
  const counter = path.join(home, '.claude', 'braynee-issue-counter.json');
  const repos = fs.existsSync(counter) ? Object.keys(JSON.parse(fs.readFileSync(counter, 'utf8'))) : [];
  eq('a signed close is counted for the repo it ran in', repos.map((r) => path.basename(r)), ['b']);

  fs.writeFileSync(path.join(B, '.beads', 'issues.jsonl'), '{"id":"x-12","title":"t","status":"open"}\n');
  const pr = run('beads-pr-external-ref.js', `(cd "${sh(B)}" && gh pr create --title "fix: y (x-12)")`, 'https://github.com/o/r/pull/7');
  eq('a PR is matched against the issues of the repo it was opened in', /references x-12/.test(pr.stdout), true);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`bd-calls: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log(`  FAIL: ${f}`);
process.exit(fails.length ? 1 : 0);
