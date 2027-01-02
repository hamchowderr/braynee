'use strict';

// beads-setup.js — give one code repo beads: `bd init`, the export and
// validation settings, a backup destination and bd's git hooks. Moved out of
// check-beads-init.js so a repo can also be set up when Claude first edits or
// commits in it, not only when a session opens there (cp-aek8.16).
//
//   setUpBeads(repo, hook)  → { state, message }
//     state: 'ready' (already set up), 'created', 'failed', 'no-bd' or 'busy'
//            (another session is on it, a try just failed, or work is staged)
//     message: what Claude should read, or ''

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const log = require('./hook-logger.js');
const { findBeadsRoot } = require('./is-code-context.js');
const { backupDestination, claimBackupDir, hashOf, rememberRepo, repoEntry, reposDir, uniqueName } = require('./code-repos.js');

function isBdOnPath() {
  try {
    execSync('bd --version', { encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function tryBdInit(cwd, prefix) {
  // --shared-server + --external is the canonical pair: the shared Dolt
  // server is a user-machine singleton managed outside bd's per-project
  // lifecycle. Without --external, bd may try to start a second server on
  // the already-bound port and fail (especially on Windows, where the
  // process-detection probe is non-deterministic).
  //
  // --skip-agents: bd init's default agent-doc generation writes AGENTS.md,
  // CLAUDE.md AND .claude/settings.json. The CLAUDE.md / settings.json writes
  // would clobber a real project's own files (settings.json carries the
  // project's Claude Code config; CLAUDE.md its agent context). We keep this
  // skip and instead write a minimal AGENTS.md ourselves below, only when the
  // project has no agent doc at all (see finishBdSetup) — never overwriting.
  //
  // --skip-hooks: bd init's hook step is interactive-ish and we want a single
  // explicit, idempotent install. We run `bd hooks install` separately below.
  // NOTE: bd's *git* hooks (pre-commit/post-merge/pre-push/post-checkout/
  // prepare-commit-msg, installed into .git/hooks/) only keep
  // .beads/issues.jsonl in sync with the Dolt DB. They are completely
  // distinct from braynee's Claude-Code *event* hooks (SessionStart,
  // PreCompact, etc., wired via the plugin's hooks.json) — different
  // mechanism, different files, no conflict. Skipping bd's git hooks at
  // init time was the ROOT CAUSE of the recurring .beads/issues.jsonl
  // merge conflicts on PRs, so we now install them right after.
  //
  // --non-interactive avoids stdin prompts when bd runs under the hook.
  const ignoreBefore = readOrNull(path.join(cwd, '.gitignore'));
  const run = (external) => bdOutput(`init --shared-server ${external ? '--external ' : ''}-p "${prefix}" --skip-agents --skip-hooks --non-interactive`, cwd, 60_000);
  let r = run(true);
  // Nothing listens on the shared server's port, so there is no second server to
  // collide with: without --external bd starts the shared one itself.
  if (!r.ok && /connection refused|actively refused/i.test(r.out)) { undoInit(cwd, ignoreBefore); r = run(false); }
  if (!r.ok) undoInit(cwd, ignoreBefore);
  return { ok: r.ok, error: errorLine(r.out) };
}

const readOrNull = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

// A failed `bd init` leaves an empty `.beads/` and its .gitignore lines behind,
// and the next check would take the repo for set up. Put both back.
function undoInit(cwd, ignoreBefore) {
  fs.rmSync(path.join(cwd, '.beads'), { recursive: true, force: true });
  const ignore = path.join(cwd, '.gitignore');
  if (ignoreBefore === null) fs.rmSync(ignore, { force: true });
  else if (readOrNull(ignore) !== ignoreBefore) fs.writeFileSync(ignore, ignoreBefore);
}

/** Run one bd command; output is stdout and stderr together. */
function bdOutput(args, cwd, timeout) {
  try {
    return { ok: true, out: execSync(`bd ${args}`, { cwd, encoding: 'utf8', timeout, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) };
  } catch (err) {
    return { ok: false, out: `${err.stdout || ''}${err.stderr || ''}` || err.message };
  }
}

const errorLine = (out) => (/^Error: .*$/m.exec(out || '') || [(out || '').trim().split('\n')[0]])[0];

/**
 * The issue prefix for a new repo, which is also its database name on the shared
 * server. bd init on a name that is taken succeeds and leaves the repo pointing
 * at the other project's database (bd 1.5.1), so a second `app` gets a suffix.
 */
function prefixFor(repo, home = os.homedir()) {
  let name = path.basename(repo).replace(/[^\w-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '').slice(0, 50);
  if (!/^[A-Za-z]/.test(name)) name = name ? `p_${name}` : 'project';
  // bd writes the database name with underscores: my-app becomes my_app.
  const taken = fs.existsSync(path.join(home, '.beads', 'shared-server', 'dolt', name.replace(/-/g, '_')));
  return taken ? `${name}-${hashOf(repo).slice(0, 4)}` : name;
}

// Ensure the beads export config is fleet-correct on EVERY project braynee
// touches (not just fresh inits) — this is the durable fix for the fleet-wide
// stale-jsonl bug (cp-uif3.1, [[beads-jsonl-untrack-fix]]):
//   export.auto=true     bd re-exports .beads/issues.jsonl after each write, so
//                        braynee's server-free read-hooks (lib/read-issues-jsonl.js
//                        + ~10 consumers) never operate on stale data. bd 1.1.0
//                        flipped this default to false, which silently froze the
//                        fleet's jsonl (weeks-to-months stale → wrong vault mirror).
//   export.git-add=false bd re-exports but never re-STAGES the jsonl into the git
//                        index — the recurring checkout-block / merge-conflict cause.
// Idempotent + guarded: reads the current value first and only writes on drift, so
// a correctly-configured project pays no write cost per session. Best-effort — any
// failure is logged and never aborts the hook. This hook never mutates the git index;
// untracking an already-tracked jsonl (git rm --cached + root .gitignore) is a
// one-time per-repo rollout step, deliberately NOT done here.
function ensureBeadsExportConfig(cwd) {
  // Read the current export.* values straight from .beads/config.yaml (a fast fs
  // read) and only shell out to `bd config set` when the FILE shows drift. This
  // keeps SessionStart lean and server-independent: an already-healed repo (the
  // common case) and a repo with no config.yaml both cost ZERO bd subprocesses —
  // only genuine drift on an initialized repo spawns bd. export.* is stored in
  // config.yaml (per `bd config` help), not the Dolt DB, so this never waits on
  // the shared Dolt server (which can hang/flake — the reason this is file-first).
  const cfgPath = path.join(cwd, '.beads', 'config.yaml');
  let cfgText;
  try {
    cfgText = fs.readFileSync(cfgPath, 'utf8');
  } catch {
    // No config.yaml → the project was never fully `bd init`'d; `bd config set`
    // would only error ("run bd init first"). Nothing to heal cheaply — skip.
    return [{ key: 'export', ok: true, skipped: 'no config.yaml (needs bd init)' }];
  }

  // bd writes the block form `export:\n    auto: true`; tolerate the flat
  // `export.auto: true` form too. export.auto must be explicitly true;
  // export.git-add defaults to false, so it only needs fixing when explicitly true.
  const blockMatch = cfgText.match(/^export:[ \t]*\n((?:[ \t]+\S.*\n?)*)/m);
  const block = blockMatch ? blockMatch[1] : '';
  const autoTrue = /(^|\n)[ \t]*auto:[ \t]*true\b/.test(block) || /(^|\n)[ \t]*export\.auto:[ \t]*true\b/.test(cfgText);
  const gitAddTrue = /(^|\n)[ \t]*git-add:[ \t]*true\b/.test(block) || /(^|\n)[ \t]*export\.git-add:[ \t]*true\b/.test(cfgText);

  const toSet = [];
  if (!autoTrue) toSet.push(['export.auto', 'true']);
  if (gitAddTrue) toSet.push(['export.git-add', 'false']);
  if (toSet.length === 0) return [{ key: 'export', ok: true, changed: false }];

  const results = [];
  for (const [key, want] of toSet) {
    try {
      execSync(`bd config set ${key} ${want}`, {
        cwd, encoding: 'utf8', timeout: 10_000,
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
      results.push({ key, ok: true, changed: true });
    } catch (err) {
      results.push({ key, ok: false, error: (err.stderr?.toString() || err.message || '').split('\n')[0] });
    }
  }
  return results;
}

// The create-time section guard. With validation.on-create=error, bd refuses a
// `bd create` that lacks the sections its type requires (task/feature/story:
// Acceptance Criteria; bug: + Steps to Reproduce; epic: Success Criteria;
// decision: Decision/Rationale/Alternatives; spike: Goal/Findings) and lets
// chores and milestones through untouched. bd leaves it unset (`none`), which is
// how whole backlogs of title-only issues accumulate.
//
// Set on a FRESH init only: an existing repo may have a reason for its value,
// and /braynee:health is where an existing repo gets it repaired. The key lives
// in config.yaml, so the read is a file read. "strict" is not a bd value (bd
// 1.3.0 treats it as none), so only warn and error count as already on.
const GUARD_VALUE = 'error';
function validationGuardValue(cfgText) {
  const m = /^validation\.on-create:[ \t]*["']?([A-Za-z]+)["']?/m.exec(cfgText || '')
    || /^validation:[ \t]*\n(?:[ \t]+\S.*\n)*?[ \t]+on-create:[ \t]*["']?([A-Za-z]+)["']?/m.exec(cfgText || '');
  return m ? m[1].toLowerCase() : 'none';
}

function ensureValidationGuard(cwd) {
  let cfgText = '';
  try { cfgText = fs.readFileSync(path.join(cwd, '.beads', 'config.yaml'), 'utf8'); } catch {
    return { ok: false, error: 'no config.yaml (needs bd init)' };
  }
  const current = validationGuardValue(cfgText);
  if (current === 'warn' || current === 'error') return { ok: true, changed: false, value: current };
  try {
    execSync(`bd config set validation.on-create ${GUARD_VALUE}`, {
      cwd, encoding: 'utf8', timeout: 10_000,
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    return { ok: true, changed: true, value: GUARD_VALUE };
  } catch (err) {
    return { ok: false, error: (err.stderr?.toString() || err.message || '').split('\n')[0] };
  }
}

/**
 * Give the repo a backup destination unless it has one. Recorded in the repo
 * list, so this asks bd once per repo and not on every session.
 */
function ensureBackup(cwd) {
  const status = bdOutput('backup status', cwd, 30_000);
  if (!status.ok) return { ok: false, error: errorLine(status.out) };
  let destination = backupDestination(status.out);
  const changed = !destination;
  if (changed) {
    try { destination = `file://${claimBackupDir(cwd, path.join(os.homedir(), 'beads-backups'))}`; }
    catch (err) { return { ok: false, error: err.message }; }
    const r = bdOutput(`backup init "${destination}"`, cwd, 30_000);
    if (!r.ok) return { ok: false, error: errorLine(r.out) };
  }
  rememberRepo(cwd, { backup: destination });
  return { ok: true, changed };
}

// Run after a successful `bd init` to leave the project CLEAN in `bd doctor`:
//   1. `bd hooks install` — installs bd's git hooks (.git/hooks/) that keep
//      .beads/issues.jsonl synced. Idempotent: bd uses section markers and a
//      re-run just rewrites its own block, preserving any user hook content.
//   2. Minimal AGENTS.md — ONLY when the project has neither AGENTS.md nor
//      CLAUDE.md (bd doctor accepts either). Never overwrites an existing one,
//      so a project's own agent doc is left untouched.
//   3. `bd vc commit` — commits the freshly-written bd Dolt config so the
//      project doesn't come up with an uncommitted "config: modified" change.
//      "Nothing to commit" (exit 0) on a re-run, so it's a safe no-op.
// Every step is best-effort and guarded: a failure in one never aborts the
// others or the hook. Re-running on an already-set-up project is a clean
// no-op (the SessionStart guard normally prevents re-entry anyway).
function finishBdSetup(cwd) {
  const steps = [];

  // 0. Backup destination (cp-uif3.2). A project that starts tracking work with
  //    no recovery path accrues history that exists in exactly one place, and
  //    nobody goes back to configure it later — which is how 36 repos reached
  //    2679 issues with one backup between them.
  //
  //    OUTSIDE the project (~/beads-backups/<name>, see claimBackupDir): an in-project
  //    .beads/backup dies with `rm -rf <project>`, a likelier way to lose a repo
  //    than disk failure.
  //
  //    Configuring is not protecting: bd backup sync is MANUAL, so the daily
  //    beads-dr-sync hook is what keeps this destination from silently rotting.
  steps.push({ step: 'backup-destination', ...ensureBackup(cwd) });

  // 1. git hooks (.git/hooks/) — only meaningful inside a git repo.
  if (fs.existsSync(path.join(cwd, '.git'))) {
    try {
      execSync('bd hooks install', {
        cwd,
        encoding: 'utf8',
        timeout: 20_000,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      steps.push({ step: 'git-hooks', ok: true });
    } catch (err) {
      steps.push({ step: 'git-hooks', ok: false, error: err.stderr?.toString() || err.message });
    }
  }

  // 2. Agent doc — write a minimal AGENTS.md only if NOTHING exists yet.
  try {
    const hasAgents = fs.existsSync(path.join(cwd, 'AGENTS.md'));
    const hasClaude = fs.existsSync(path.join(cwd, 'CLAUDE.md'));
    if (!hasAgents && !hasClaude) {
      const doc =
        '## Issue Tracking\n\n' +
        'This project uses **bd (beads)** for issue tracking.\n' +
        'Run `bd prime` for full workflow context, or install hooks ' +
        '(`bd hooks install`) for auto-injection.\n\n' +
        '**Quick reference:**\n' +
        '- `bd ready` — Find unblocked work\n' +
        '- `bd create "Title" --type task --priority 2 --design "<how + trade-off>" --acceptance "<verifiable outcomes>"` — Create issue (tasks/features need Acceptance; chores need nothing)\n' +
        '- `bd update <id> --claim` — Claim work atomically\n' +
        '- `bd close <id>` — Complete work\n' +
        '- `bd dolt push` — Push beads data to remote\n\n' +
        'For full workflow details: `bd prime`\n';
      fs.writeFileSync(path.join(cwd, 'AGENTS.md'), doc, 'utf8');
      steps.push({ step: 'agents-md', ok: true, wrote: true });
    } else {
      steps.push({ step: 'agents-md', ok: true, wrote: false });
    }
  } catch (err) {
    steps.push({ step: 'agents-md', ok: false, error: err.message });
  }

  // 3. Commit the bd Dolt config so the project isn't left "config: modified".
  try {
    execSync('bd vc commit -m "braynee auto-init: commit initial bd config"', {
      cwd,
      encoding: 'utf8',
      timeout: 20_000,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    steps.push({ step: 'vc-commit', ok: true });
  } catch (err) {
    // "Nothing to commit" exits 0, so a non-zero here is a real failure.
    steps.push({ step: 'vc-commit', ok: false, error: err.stderr?.toString() || err.message });
  }

  return steps;
}

const NO_BD = `# Beads CLI Missing\n\n` +
  `The \`bd\` CLI is not installed, but Beads is mandatory for all code projects.\n\n` +
  `**Ask the user once:** "Install \`bd\` now? (Y/n)"\n\n` +
  `On yes, run the platform-appropriate install:\n` +
  `- Windows (PowerShell): \`irm https://raw.githubusercontent.com/gastownhall/beads/main/install.ps1 | iex\`\n` +
  `- npm (cross-platform): \`npm install -g @beads/bd\`\n\n` +
  `Also recommend installing the official slash-command plugin: \`/plugin install beads@beads-marketplace\`\n\n` +
  `After install, this session needs no further action — braynee picks up Beads automatically.\n`;

/** Is something staged in this repo? */
const hasStagedWork = (repo) => spawnSync('git', ['diff', '--cached', '--quiet'],
  { cwd: repo, timeout: 10_000, stdio: 'ignore', windowsHide: true }).status === 1;

const RETRY_MS = 10 * 60 * 1000;

/**
 * One setup per repo at a time, and after a failure no new try for RETRY_MS:
 * Claude edits files in parallel, and every edit would run `bd init` again.
 * Returns the function that releases the claim, or null when it is held.
 */
function claimSetup(repo) {
  const lock = path.join(reposDir(), `${uniqueName(repo)}.lock`);
  fs.mkdirSync(reposDir(), { recursive: true });
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs > RETRY_MS) fs.rmdirSync(lock);
  } catch { /* no claim yet, or another session just cleared the old one */ }
  try { fs.mkdirSync(lock); } catch { return null; }
  return () => fs.rmSync(lock, { recursive: true, force: true });
}

function setUpBeads(repo, hook) {
  const name = path.basename(repo);
  const beadsRoot = findBeadsRoot(repo);
  if (beadsRoot) {
    for (const c of ensureBeadsExportConfig(beadsRoot)) {
      if (c.ok) log.info(hook, `export-config ${c.key}: ok${c.changed ? ' (healed drift)' : ''}`);
      else log.warn(hook, `export-config ${c.key} failed: ${c.error}`);
    }
    const entry = repoEntry(beadsRoot);
    if (!entry) rememberRepo(beadsRoot);
    if (!(entry && entry.backup) && isBdOnPath()) {
      const release = claimSetup(beadsRoot);
      if (release) {
        const b = ensureBackup(beadsRoot);
        if (b.ok) { release(); log.info(hook, `backup destination for ${name}: ok${b.changed ? ' (set)' : ''}`); }
        else log.warn(hook, `backup destination for ${name} failed: ${b.error}`);
      }
    }
    return { state: 'ready', message: '' };
  }

  rememberRepo(repo);
  // bd init ends with a git commit that takes everything staged with it, and bd
  // 1.5.1 has no switch for that. Wait: the user's own commit brings this hook back.
  if (hasStagedWork(repo)) {
    log.info(hook, `beads setup of ${name} waits for the staged changes to be committed`);
    return { state: 'busy', message: '' };
  }
  const release = claimSetup(repo);
  if (!release) return { state: 'busy', message: '' };
  if (!isBdOnPath()) {
    log.warn(hook, 'bd not on PATH');
    return { state: 'no-bd', message: NO_BD };
  }

  const prefix = prefixFor(repo);
  log.warn(hook, `no .beads/ found in ${name} — running bd init`);
  const init = tryBdInit(repo, prefix);
  if (!init.ok) {
    log.error(hook, `bd init failed: ${init.error}`);
    return {
      state: 'failed',
      message: `# Beads Setup Failed\n\n\`${name}\` is a code repo without beads, and \`bd init\` failed there: \`${init.error}\`\n\n` +
        `Nothing was left behind in the repo. Braynee tries again in 10 minutes; \`bd doctor\` shows what is wrong.\n`,
    };
  }
  for (const c of ensureBeadsExportConfig(repo)) {
    if (!c.ok) log.warn(hook, `export-config ${c.key} failed: ${c.error}`);
  }
  // Turn the create-time section guard on before the first issue exists.
  const guard = ensureValidationGuard(repo);
  if (!guard.ok) log.warn(hook, `validation.on-create failed: ${guard.error}`);
  for (const s of finishBdSetup(repo)) {
    if (s.ok) log.info(hook, `finishBdSetup ${s.step}: ok${s.wrote === false ? ' (skipped, doc exists)' : ''}`);
    else log.warn(hook, `finishBdSetup ${s.step} failed: ${(s.error || '').split('\n')[0]}`);
  }
  release();
  log.info(hook, `bd init succeeded for ${name}`);
  return {
    state: 'created',
    message: `# Beads Initialized\n\n` +
      `\`${name}\` is a code repo without issue tracking, so braynee set up beads in it: \`bd init\` ` +
      `(issue prefix \`${prefix}\`), bd's git hooks, a daily backup and an agent doc if it had none.\n\n` +
      (guard.ok
        ? `The create-time guard is on (\`validation.on-create: ${guard.value}\`): \`bd create\` refuses an ` +
          `issue missing the sections its type needs (Acceptance Criteria for tasks and features), and ` +
          `chores go through untouched.\n\n`
        : '') +
      `Use \`bd create "Title" --design "..." --acceptance "..."\`, \`bd list\`, \`bd update <id> --claim\` to track work. ` +
      `Braynee hooks log bd status changes to the project session note automatically.\n`,
  };
}

module.exports = {
  GUARD_VALUE, validationGuardValue, ensureValidationGuard, prefixFor, setUpBeads, isBdOnPath, NO_BD,
};
