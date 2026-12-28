// beads-version-check.js
// Hook: SessionStart — detect a bd (beads) upgrade between sessions and surface
// what changed, so the agent can adapt its workflow. Adopts the pattern from
// gastownhall/beads examples/startup-hooks/bd-version-check.sh, but in-plugin.
//
// State: the last bd version braynee announced is kept in the repo's git folder
// (`braynee.json`, shared by all its worktrees), or in .beads/ without git. It
// is never written to .beads/metadata.json: git tracks that file, so every
// worktree looked edited and `bd worktree remove` refused to delete it. A mark
// an earlier version left there is read once, and taken back out when it is the
// file's only change.
//
// Behaviour (always exit 0, never blocks):
//   - not a code context / no project .beads / bd not on PATH / no metadata.json
//       → silent no-op (let check-beads-init own the "no beads" story)
//   - first time we see this repo (no seen-version) → seed it silently
//   - version unchanged → nothing to do
//   - version changed → announce the upgrade with `bd info --whats-new`,
//       best-effort refresh bd's git hooks, and record the new version
//
// Output is plain markdown on stdout → injected into the session context (same
// mechanism as check-beads-init).

'use strict';

const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
const { isDeepStrictEqual } = require('util');
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const { findCodeRoot, findBeadsRoot, sessionDir } = require(path.join(__dirname, 'lib', 'is-code-context.js'));

const HOOK = 'beads-version-check';
const SEEN_KEY = 'braynee_seen_bd_version';
const WHATS_NEW_CAP = 2000; // don't dump a huge changelog into context

// Pure decision — exported for the self-test. Given the running bd version and
// the version we last recorded, decide what to do. Covers upgrade AND
// downgrade/rollback (any change is worth surfacing).
function decideVersionChange(current, seen) {
  if (!current) return { emit: false, seed: false };        // couldn't read bd
  if (!seen) return { emit: false, seed: true, next: current }; // first run → seed
  if (seen === current) return { emit: false, seed: false };    // unchanged
  return { emit: true, seed: true, next: current, from: seen, to: current };
}

function bdExec(args, timeout) {
  return execSync(`bd ${args}`, {
    encoding: 'utf8', timeout, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
}

function bdVersion() {
  try {
    const m = bdExec('version', 5000).match(/(\d+\.\d+\.\d+)/);
    return m ? m[1] : null;
  } catch { return null; }
}

function bdWhatsNew() {
  try {
    const out = bdExec('info --whats-new', 8000).trim();
    return out.length > WHATS_NEW_CAP ? out.slice(0, WHATS_NEW_CAP) + '\n… (truncated — run `bd info --whats-new`)' : out;
  } catch { return ''; }
}

function refreshGitHooks(cwd) {
  try { bdExecIn('hooks install', cwd, 20000); return true; } catch { return false; }
}

function bdExecIn(args, cwd, timeout) {
  return execSync(`bd ${args}`, {
    cwd, encoding: 'utf8', timeout, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
}

function metaPathFor(beadsRoot) {
  return path.join(beadsRoot, '.beads', 'metadata.json');
}

function readMeta(metaPath) {
  try { return JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { return null; }
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  } catch { return null; }
}

function statePathFor(beadsRoot) {
  const dir = (git(['rev-parse', '--path-format=absolute', '--git-common-dir'], beadsRoot) || '').trim();
  return dir ? path.join(dir, 'braynee.json') : path.join(beadsRoot, '.beads', 'braynee.json');
}

function writeSeen(statePath, version) {
  try {
    fs.writeFileSync(statePath, JSON.stringify({ ...(readMeta(statePath) || {}), [SEEN_KEY]: version }, null, 2) + '\n', 'utf8');
    return true;
  } catch { return false; }
}

// Is the old mark the only difference between metadata.json and git's copy?
function onlyMarkDiffers(current, tracked) {
  if (!current || !tracked || !(SEEN_KEY in current) || SEEN_KEY in tracked) return false;
  const { [SEEN_KEY]: _mark, ...rest } = current;
  return isDeepStrictEqual(rest, tracked);
}

function removeOldMark(beadsRoot, json) {
  if (!(SEEN_KEY in json)) return false;
  let tracked = null;
  try { tracked = JSON.parse(git(['show', ':./.beads/metadata.json'], beadsRoot) || 'null'); } catch { return false; }
  if (!onlyMarkDiffers(json, tracked)) return false;
  return git(['checkout', '--', '.beads/metadata.json'], beadsRoot) !== null;
}

function main(data) {
  const codeRoot = findCodeRoot(sessionDir(data));
  if (!codeRoot) return process.exit(0);

  const beadsRoot = findBeadsRoot(codeRoot);
  if (!beadsRoot) return process.exit(0); // no project beads → nothing to track

  const current = bdVersion();
  if (!current) return process.exit(0);   // bd not on PATH → silent

  const metaPath = metaPathFor(beadsRoot);
  const json = readMeta(metaPath);
  if (!json) return process.exit(0);      // no metadata.json → check-beads-init owns setup

  const statePath = statePathFor(beadsRoot);
  const seen = (readMeta(statePath) || {})[SEEN_KEY] || json[SEEN_KEY];
  const decision = decideVersionChange(current, seen);
  // Only drop the old mark once the version is safely recorded elsewhere.
  if (writeSeen(statePath, current)) removeOldMark(beadsRoot, json);
  if (!decision.emit) return process.exit(0); // first-run seed or unchanged → silent

  log.info(HOOK, `bd changed ${decision.from} → ${decision.to}`);
  const whatsNew = bdWhatsNew();
  const hooksRefreshed = refreshGitHooks(beadsRoot);

  process.stdout.write(
    `# Beads (bd) upgraded: ${decision.from} → ${decision.to}\n\n` +
    `The \`bd\` CLI changed since your last session in \`${path.basename(beadsRoot)}\`. ` +
    `Review what changed and adapt your beads workflow if needed.\n\n` +
    (whatsNew ? '```\n' + whatsNew + '\n```\n\n' : `Run \`bd info --whats-new\` to see the changelog.\n\n`) +
    (hooksRefreshed ? `braynee also refreshed bd's git hooks to match ${decision.to}.\n\n` : '')
  );
  process.exit(0);
}

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    try { main(input ? JSON.parse(input) : {}); }
    catch (e) { log.error(HOOK, `crash: ${e.message}`); process.exit(0); }
  });
} else {
  // Required by the self-test: expose the pure decision without running main.
  module.exports = { decideVersionChange, onlyMarkDiffers, statePathFor, writeSeen, removeOldMark, SEEN_KEY };
}
