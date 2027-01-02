#!/usr/bin/env node
// bd-command-result.test.js — cp-snh2.
//
// Two defects that both attached state to something that never happened:
//
//   1. Every bd-id capture used ([\w-]+), and \w excludes `.`, so every dotted
//      sub-issue id truncated to its PARENT: cp-uif3.3 -> cp-uif3. In
//      beads-status-sync that id drove the vault mirror, so closing a
//      SUBTASK marked the parent EPIC complete. 50 of 247 issues in this
//      repo (20%) carry a dotted id.
//   2. The hooks fired on the command TEXT without checking whether it
//      succeeded, so a failed `bd close` was recorded as a closed issue.
//
// Behavioral: drives the real hooks over stdin, since the whole class of bug is
// about what the hook DOES with a payload, not how its regex reads.
//
// Pure Node, no deps, cross-platform. Exit 0 = pass, 1 = fail.

'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { bdOutcome, bdSucceeded } = require('./bd-command-result.js');

let pass = 0, fail = 0;
const fails = [];
const ok = (name, cond, detail) => {
  if (cond) pass++;
  else { fail++; fails.push(name + (detail ? ` — ${detail}` : '')); }
};
const eq = (name, got, want) => ok(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const HOOKS = path.join(__dirname, '..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'snh2-'));

try {
  const repo = path.join(sandbox, 'proj');
  fs.mkdirSync(path.join(repo, '.beads'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.beads', 'issues.jsonl'), '');

  // ── 1. outcome classification ─────────────────────────────────────────────
  eq('a numeric zero exit is success', bdOutcome({ tool_response: { exit_code: 0 } }), 'success');
  eq('a numeric non-zero exit is failure', bdOutcome({ tool_response: { exit_code: 1 } }), 'failure');
  eq('bd\'s success marker is recognized',
     bdOutcome({ tool_response: { stdout: '✓ Closed cp-abc — title: done' } }), 'success');
  eq('an Error: line is failure',
     bdOutcome({ tool_response: { stderr: 'Error: unknown flag --dry-run' } }), 'failure');
  eq('a Usage: line is failure',
     bdOutcome({ tool_response: { stdout: 'Usage: bd close <id>' } }), 'failure');
  eq('no tool_response at all is unknown', bdOutcome({}), 'unknown');
  eq('empty output is unknown', bdOutcome({ tool_response: { stdout: '   ' } }), 'unknown');

  // The tie-break that matters: bd prints benign warnings to stderr alongside a
  // SUCCESSFUL mutation (the auto-export shrink guard fires constantly here).
  // Treating that as failure would suppress real events and deepen cp-na6c.
  eq('success beats a benign stderr warning',
     bdOutcome({ tool_response: {
       stdout: '✓ Closed cp-abc — title',
       stderr: 'Warning: auto-export failed: auto-export shrink guard: refusing to overwrite',
     } }), 'success');
  ok('unknown is treated as "act" — never silently drop a real event',
     bdSucceeded({}) === true && bdSucceeded({ tool_response: { stdout: '' } }) === true);
  ok('only visible failure suppresses',
     bdSucceeded({ tool_response: { exit_code: 2 } }) === false);

  // ── 2. what beads-status-sync records, read back from its state file ───────
  // HOME points at the sandbox, and PATH holds only node, so neither the real
  // active issue nor a real bd is touched.
  const home = path.join(sandbox, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const ACTIVE = path.join(home, '.claude', 'beads-active-issue.json');
  const activeId = () => {
    try { return JSON.parse(fs.readFileSync(ACTIVE, 'utf8')).id; } catch { return null; }
  };
  const fire = (command, toolResponse) => spawnSync(process.execPath, [path.join(HOOKS, 'beads-status-sync.js')], {
    input: JSON.stringify({ cwd: repo, tool_name: 'Bash', tool_input: { command }, tool_response: toolResponse }),
    encoding: 'utf8', timeout: 30000, windowsHide: true, cwd: repo,
    env: {
      ...process.env, HOME: home, USERPROFILE: home, BRAYNEE_VAULT: path.join(sandbox, 'vault'), PATH: path.dirname(process.execPath),
      BRAYNEE_DOLT_CAP: '1', BRAYNEE_HOOK_LOG: path.join(sandbox, 'hook.log'),
    },
  });
  const OK = { stdout: '✓ Updated issue: cp-x — t', exit_code: 0 };
  const FAILED = { stdout: '', stderr: 'Error: unknown flag: --dry-run', exit_code: 1 };

  fire('bd update cp-uif3.9 --claim', FAILED);
  eq('a FAILED claim records nothing', activeId(), null);

  // The parent id is a prefix of the dotted one, so compare the whole id.
  for (const id of ['cp-uif3.3', 'cp-ccsh.11', 'cp-fs2']) {
    fire(`bd update ${id} --claim`, OK);
    eq(`a claim records the whole id (${id})`, activeId(), id);
  }

  fire('bd close cp-fs2 --reason="" --dry-run', FAILED);
  eq('a FAILED close leaves the active issue', activeId(), 'cp-fs2');
  fire('bd close cp-fs2', OK);
  eq('a close that worked clears it', activeId(), null);
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}

if (fail === 0) {
  console.log(`bd-command-result.test.js: ${pass} passed, 0 failed`);
  process.exit(0);
} else {
  console.error(`bd-command-result.test.js: ${pass} passed, ${fail} FAILED`);
  for (const f of fails) console.error(`  FAIL: ${f}`);
  process.exit(1);
}
