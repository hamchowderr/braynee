#!/usr/bin/env node
// check-beads-init.js
// Hook: SessionStart + PostToolUse (Write|Edit|NotebookEdit, Bash|PowerShell).
// Gives every code repo Claude works in beads, wherever it is kept:
//   - SessionStart: the repo the session opened in;
//   - an edit: the repo holding the edited file;
//   - a git commit: the repo it was made in.
// The last two reach a repo worked on from a session in a parent folder. Reading
// a repo never sets it up. What counts as a code repo: lib/code-repos.js. The
// setup itself, including the daily backup's destination: lib/beads-setup.js.
//
// The text goes into Claude's context so Claude can act on it (ask the user
// about a missing bd, mention the new tracker). Never blocks.

const fs = require('fs');
const path = require('path');
const os = require('os');
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const { findCodeRoot, findBeadsRoot, sessionDir } = require(path.join(__dirname, 'lib', 'is-code-context.js'));
const { findCodeRepo, rememberRepo, repoEntry } = require(path.join(__dirname, 'lib', 'code-repos.js'));
const { isBdOnPath, setUpBeads, NO_BD } = require(path.join(__dirname, 'lib', 'beads-setup.js'));

const HOOK = 'check-beads-init';
const PLUGINS_CACHE = path.join(os.homedir(), '.claude', 'plugins', 'cache');

function isBeadsPluginInstalled() {
  if (!fs.existsSync(PLUGINS_CACHE)) return false;
  try {
    for (const marketplace of fs.readdirSync(PLUGINS_CACHE, { withFileTypes: true })) {
      if (!marketplace.isDirectory()) continue;
      const beadsDir = path.join(PLUGINS_CACHE, marketplace.name, 'beads');
      if (fs.existsSync(beadsDir)) return true;
    }
  } catch { /* probe over the plugin cache — unreadable means "not installed" */ }
  return false;
}

const PLUGIN_TIP = `# Beads Plugin Recommendation\n\n` +
  `\`bd\` CLI is installed but the official \`beads\` Claude Code plugin is not. ` +
  `It provides slash commands (\`/ready\`, \`/create\`, \`/show\`), the canonical \`beads\` skill, and the autonomous \`task-agent\`.\n\n` +
  `**Ask the user once:** "Install the beads plugin? (Y/n)" — on yes, run \`/plugin install beads@beads-marketplace\`.\n\n`;

/** The folders a finished tool call changed something in. */
function foldersWorkedIn(data) {
  const input = data.tool_input || {};
  if (/^(?:Write|Edit|NotebookEdit)$/.test(data.tool_name || '')) {
    const file = input.file_path || input.notebook_path;
    return file ? [path.dirname(path.resolve(data.cwd || '.', file))] : [];
  }
  const command = String(input.command || '');
  if (!/^(?:Bash|PowerShell)$/.test(data.tool_name || '') || !/\bcommit\b/.test(command)) return [];
  const { resolveSegments, shellFor } = require(path.join(__dirname, 'lib', 'git-command.js'));
  const commits = (cwd) => resolveSegments(command, cwd, { shell: shellFor(data.tool_name) })
    .filter((s) => s.git && s.git.sub === 'commit');
  // The payload's cwd is where the shell ended up, so it may already include the
  // command's own `cd` (see lib/bd-calls.js). Resolve a relative folder from it
  // only when it is no repo itself: `(cd app && git commit)` in a parent folder.
  const from = data.cwd && !findCodeRepo(data.cwd) ? data.cwd : null;
  return commits(from).map((s) => s.dir || data.cwd).filter(Boolean);
}

function onSessionStart(data) {
  const dir = sessionDir(data);
  const repo = findCodeRepo(dir);
  if (repo) {
    if (!isBdOnPath()) {
      rememberRepo(repo);
      process.stdout.write(NO_BD);
      return;
    }
    if (!isBeadsPluginInstalled()) process.stdout.write(PLUGIN_TIP);
    process.stdout.write(setUpBeads(repo, HOOK).message);
    return;
  }
  // Not a code repo, but someone set beads up here: keep its settings and backup.
  const beadsRoot = findCodeRoot(dir) && findBeadsRoot(dir);
  if (beadsRoot) setUpBeads(beadsRoot, HOOK);
}

function onWork(data) {
  const messages = [];
  for (const dir of new Set(foldersWorkedIn(data))) {
    const repo = findCodeRepo(dir);
    if (!repo) continue;
    const beadsRoot = findBeadsRoot(repo);
    const entry = beadsRoot && repoEntry(beadsRoot);
    if (entry && entry.backup) continue;
    // Same cap as the other bd hooks: start nothing while dolt servers pile up.
    if (require(path.join(__dirname, 'lib', 'dolt-guard.js')).overCap()) continue;
    messages.push(setUpBeads(repo, HOOK).message);
  }
  const additionalContext = messages.filter(Boolean).join('\n');
  if (additionalContext) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } }));
  }
}

module.exports = { foldersWorkedIn };

// Only a direct run reads stdin, so the unit test can require the helpers.
if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    try {
      let data = {};
      try { data = JSON.parse(input || '{}'); }
      catch (parseErr) { log.warn(HOOK, `unparseable stdin, using empty payload: ${parseErr.message}`); }
      if (data.hook_event_name === 'PostToolUse') onWork(data);
      else onSessionStart(data);
    } catch (e) {
      log.error(HOOK, `crash: ${e.message}`);
    }
    process.exit(0);
  });
}
