// beads-claim-to-branch.js
// Hook: PostToolUse (Bash, self-gated to a successful `bd update <id> --claim`) —
// auto-creates a <type>/<id>-<slug> branch when an issue is claimed, in the repo
// the claim ran in, gated by a per-repo setting at .claude/braynee.local.md.
//
// Settings file (Markdown frontmatter parsed manually — keep it dumb on purpose):
//   ---
//   beads_claim_auto_branch: true   # default false
//   ---
// The prefix comes from the issue's type and labels (lib/branch-types.js).
// Skips if not on main/master (assume the user is intentionally on a branch already).

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const bdJsonLib = require(path.join(__dirname, 'lib', 'bd-json.js'));
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const { bdCalls, statusChange } = require(path.join(__dirname, 'lib', 'bd-calls.js'));
const { bdSucceeded } = require(path.join(__dirname, 'lib', 'bd-command-result.js'));
const { branchTypeFor } = require(path.join(__dirname, 'lib', 'branch-types.js'));

const HOOK = 'beads-claim-to-branch';
const { overCap } = require(path.join(__dirname, 'lib', 'dolt-guard.js'));

function run(cmd, opts = {}) {
  try { return execSync(cmd, { encoding: 'utf8', timeout: 8000, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, ...opts }).trim(); }
  catch { return null; }
}

function readSetting(repoRoot, key) {
  const settingsPath = path.join(repoRoot, '.claude', 'braynee.local.md');
  if (!fs.existsSync(settingsPath)) return null;
  try {
    const content = fs.readFileSync(settingsPath, 'utf-8');
    const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
    if (!fmMatch) return null;
    const line = fmMatch[1].split('\n').find(l => l.startsWith(`${key}:`));
    if (!line) return null;
    const val = line.split(':').slice(1).join(':').trim().toLowerCase();
    return val === 'true' || val === 'yes' || val === '1';
  } catch { return null; }
}

function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => { input += c; });
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input || '{}');
    const call = bdCalls(data.tool_input?.command, data.cwd || process.cwd(), data.tool_name)
      .find((c) => c.args.includes('--claim') && statusChange(c.args));
    if (!call || !bdSucceeded(data)) process.exit(0);
    const { issueId } = statusChange(call.args);
    const cwd = call.dir;

    const repoRoot = run('git rev-parse --show-toplevel', { cwd });
    if (!repoRoot) process.exit(0);

    if (!readSetting(repoRoot, 'beads_claim_auto_branch')) {
      log.info(HOOK, `${issueId}: auto-branch disabled (set beads_claim_auto_branch: true in .claude/braynee.local.md to enable)`);
      process.exit(0);
    }

    const currentBranch = run('git rev-parse --abbrev-ref HEAD', { cwd: repoRoot });
    if (!['main', 'master'].includes(currentBranch)) {
      log.info(HOOK, `${issueId}: already on ${currentBranch}, skipping auto-branch`);
      process.exit(0);
    }

    // dolt-guard: skip the bd query during a dolt-server flood (fall back to defaults).
    const showJson = overCap() ? null : run(`bd show ${issueId} --json`, { cwd });
    let title = issueId, type = branchTypeFor(null);
    if (showJson) {
      try {
        // bd show --json is a one-element LIST, not an object: reading .title off
        // the array always fell back to the bare id and the default prefix.
        const shown = bdJsonLib.parse(showJson);
        const issue = (Array.isArray(shown) ? shown[0] : shown) || {};
        title = issue.title || issueId;
        type = branchTypeFor(issue);
      } catch { /* bd returned unparseable JSON — fall back to the id-only branch name */ }
    }

    const branch = `${type}/${issueId}-${slugify(title)}`;
    const created = run(`git checkout -b ${branch}`, { cwd: repoRoot });
    if (created !== null) {
      log.info(HOOK, `created branch ${branch} for ${issueId}`);
      process.stdout.write(`Auto-created branch \`${branch}\` for claimed issue [${issueId}].\n`);
    } else {
      log.warn(HOOK, `failed to create branch ${branch}`);
    }
    process.exit(0);
  } catch (e) {
    log.error(HOOK, `crash: ${e.message}`);
    process.exit(0);
  }
});
