'use strict';

// claim-lab.js — test helper: two copies of one real beads database sharing a
// remote, and the claim hooks run against them the way Claude Code runs them.
// Both copies sign as `claude`, as every Claude thread does.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execSync } = require('child_process');

const META = JSON.stringify({ execution_agent_type: 'claude', execution_suggested_model: 'opus', execution_reasoning_effort: 'low', execution_mode: 'autonomous' });

function haveBd() {
  try { execSync('bd version', { stdio: 'ignore', timeout: 10000, windowsHide: true }); return true; } catch { return false; }
}

// remote: false gives one copy with nowhere to publish, which is quicker.
function makeLab(titles, { remote = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-lab-'));
  const a = path.join(root, 'a'); const b = path.join(root, 'b'); const rem = path.join(root, 'rem');
  fs.mkdirSync(a); fs.mkdirSync(rem);
  const sh = (cmd, cwd) => execSync(cmd, { cwd, encoding: 'utf8', timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BD_NON_INTERACTIVE: '1' } });
  const hook = (file, cwd, session, command, result) => spawnSync(process.execPath, [path.join(__dirname, '..', file)], {
    encoding: 'utf8', timeout: 20000, windowsHide: true, env: { ...process.env, BRAYNEE_CLAIM_GATE: '' },
    input: JSON.stringify({ session_id: `${root}${session}`, cwd, tool_name: 'Bash', tool_input: { command }, ...result }),
  });
  sh('git init -q -b main && git config user.email t@t && git config user.name t', a);
  sh('bd init -p lab --non-interactive --skip-agents --skip-hooks', a);
  const ids = titles.map((t) => JSON.parse(sh(`bd --sandbox create ${t} --type task --acceptance ok --metadata "${META.replace(/"/g, '\\"')}" --json`, a)).id);
  if (remote) {
    sh(`bd dolt remote add origin "file://${rem.replace(/\\/g, '/')}"`, a); sh('bd dolt push', a);
    fs.cpSync(a, b, { recursive: true });
  }
  return {
    a, b, rem, ids, sh,
    pre: (cwd, s, id) => hook('beads-claim-gate.js', cwd, s, `bd update ${id} --claim`),
    claim: (cwd, id) => sh(`bd --actor claude --sandbox update ${id} --claim`, cwd),
    post: (cwd, s, id, out) => hook('beads-claim-sync.js', cwd, s, `bd update ${id} --claim`, { hook_event_name: 'PostToolUse', tool_response: { stdout: out } }),
    // The claim was joined to something that failed.
    postFailed: (cwd, s, id, out) => hook('beads-claim-sync.js', cwd, s, `bd update ${id} --claim && npm test`, { hook_event_name: 'PostToolUseFailure', error: `Exit code 1\n${out}` }),
    token: (cwd, id) => [].concat(JSON.parse(sh(`bd show ${id} --json`, cwd)))[0].metadata.claim_token,
    done() { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a temp folder Windows still holds */ } },
  };
}

module.exports = { haveBd, makeLab };
