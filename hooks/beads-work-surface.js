// beads-work-surface.js
// Hook: SessionStart — When the SESSION is working on a code project (detected
// structurally, not by a ~/code prefix) with `.beads/` initialized and no
// in_progress issue, surface `bd ready` results and remind Claude that
// the only valid sources of work are: (a) a claimed in_progress issue, or
// (b) a new issue the user explicitly asks for.
//
// This is the enforcement companion to the "When changing code" rule in
// `~/.claude/CLAUDE.md`. It does not block — it informs. Claude is expected to
// ask the user before invoking the beads task-agent or claiming work.

const fs = require('fs');
const path = require('path');
const bdJsonLib = require(path.join(__dirname, 'lib', 'bd-json.js'));
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const { read } = require(path.join(__dirname, 'lib', 'claim-sync.js'));
const { makeBudget } = require(path.join(__dirname, 'lib', 'time-budget.js'));
const { readRepoIssues, isOpen } = require(path.join(__dirname, 'lib', 'read-issues-jsonl.js'));
const { readyWork, SYSTEM_TYPES } = require(path.join(__dirname, 'lib', 'ready-work.js'));
const { mainRepoRoot } = require(path.join(__dirname, 'lib', 'worktree-root.js'));
const { findCodeRoot, findBeadsRoot, sessionDir } = require(path.join(__dirname, 'lib', 'is-code-context.js'));

const HOOK = 'beads-work-surface';

// Coordination beads are not work. `bd merge-slot create` makes a P0 task
// labelled `gt:slot`: it shows in `bd ready` while free and as in_progress while
// held, so without this filter it would top the ready list and read as a
// claimed issue (cp-uif3.5). Filtered in JS, not with `--exclude-label`, so an
// older bd without that flag still gets a surface.
function isWorkIssue(i) {
  return !!i && !SYSTEM_TYPES.has(i.issue_type) && !(Array.isArray(i.labels) && i.labels.includes('gt:slot'));
}

// Sessions starting together leave a laptop so short of memory that bd needs up to
// 20 s just to start (Windows, three at once, 2027-01-02). So: one call, a short
// limit, and then the copy bd saves in the repo, which needs no program at all.
// That copy comes second because bd writes it at most once a minute, so the last
// change can be missing from it. cp-aek8.18.
const BUDGET_MS = 5_000;
const LIST = 'list --status open,in_progress,blocked,deferred --include-gates -n 0 --json';

/** { all, saved }: the unfinished issues, and when the copy used was written (null
 *  when bd itself answered). Null when neither is there. */
async function unfinished(cwd) {
  const r = await read(LIST, cwd, makeBudget(BUDGET_MS), BUDGET_MS, false);
  if (r.code === 0) {
    try {
      const all = bdJsonLib.parse(r.out);
      if (all === null || Array.isArray(all)) return { all: all || [], saved: null };
    } catch (e) { log.debug(HOOK, `list parse failed: ${e && e.message}`); }
  }
  for (const root of [mainRepoRoot(cwd), cwd]) {
    try {
      const saved = fs.statSync(path.join(root, '.beads', 'issues.jsonl')).mtime;
      log.info(HOOK, `bd gave no list (${r.code === null ? 'late' : `exit ${r.code}`}), using the saved copy`);
      return { all: readRepoIssues(cwd).filter(isOpen), saved };
    } catch { /* no copy here; try the next place */ }
  }
  return null;
}

/** 2027-01-02 09:14, on this computer's clock. */
function when(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Terminal banner — multi-line, visible to the user before they type.
// Width 60 to fit small terminals; truncates titles to keep lines compact.
const BANNER_WIDTH = 60;
const TITLE_MAX = 48;
function trunc(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function rule(char) { return char.repeat(BANNER_WIDTH); }
function banner(projectName, header, lines, footer) {
  const out = [];
  out.push(`── ${projectName} ${'─'.repeat(Math.max(0, BANNER_WIDTH - 4 - projectName.length))}`);
  out.push(`  ${header}`);
  if (lines.length) {
    out.push('');
    for (const ln of lines) out.push(`    ${ln}`);
  }
  if (footer) {
    out.push('');
    out.push(`  ${footer}`);
  }
  out.push(rule('─'));
  return out.join('\n') + '\n';
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', async () => {
  try {
    let data = {};
    if (input) {
      try { data = JSON.parse(input); } catch { data = {}; }
    }

    // F-3.2a + F-3.2b: gate on the SESSION's working dir (anchored at
    // SessionStart), detected structurally — not this event's transient cwd
    // and not a hardcoded ~/code. Keeps this SessionStart hook silent for a
    // vault-rooted session regardless of subprocess cd.
    const codeRoot = findCodeRoot(sessionDir(data));
    if (!codeRoot) process.exit(0);
    const projectName = path.basename(codeRoot);
    if (projectName.toLowerCase() === 'workspace') process.exit(0);

    const beadsRoot = findBeadsRoot(codeRoot); // excludes the global ~/.beads
    if (!beadsRoot) process.exit(0); // check-beads-init handles this case

    log.info(HOOK, `start cwd=${projectName}`);

    const found = await unfinished(beadsRoot);
    if (!found) {
      log.warn(HOOK, 'no answer from bd and no saved copy');
      process.stdout.write(
        `## Beads — Work Not Listed\n\n` +
        `bd did not give the list of issues in \`${projectName}\`, so claimed and ready work is not shown here. ` +
        `**Before changing any code:** run \`bd list --status in_progress\` and \`bd ready\`.\n`
      );
      process.stderr.write(banner(projectName, `bd did not answer`, [], `See the work with: bd ready`));
      process.exit(0);
    }
    const work = found.all.filter(isWorkIssue);
    const openCount = work.filter((i) => i.status === 'open').length;
    const age = found.saved
      ? `\nbd gave no answer in time, so this comes from the copy saved ${when(found.saved)}. Later changes are not in it: run \`bd show <id>\` before relying on a status.\n`
      : '';

    // In-progress check first — if something is claimed, no surface needed.
    const inProgress = work.filter((i) => i.status === 'in_progress');
    if (inProgress.length > 0) {
      const list = inProgress.map(i => `  [${i.id}] ${i.title}`).join('\n');
      process.stdout.write(
        `## Beads — In-Progress\n\n` +
        `You have ${inProgress.length} claimed issue${inProgress.length === 1 ? '' : 's'} in \`${projectName}\`:\n\n` +
        list + `\n\n` +
        `Resume work on the most relevant one. Use \`bd show <id>\` for full context.\n` + age
      );
      // Banner visible to the user in the terminal — multi-line so they
      // can see WHAT they're working on, not just the count.
      const bannerLines = inProgress.map(i => `• [${i.id}] ${trunc(i.title, TITLE_MAX)}`);
      process.stderr.write(banner(
        projectName,
        `${inProgress.length} in progress · ${openCount} open`,
        bannerLines,
        `Resume one above, or "/braynee:recap" for full context`
      ));
      process.exit(0);
    }

    // Nothing in_progress — surface ready work.
    const ready = readyWork(found.all).filter(isWorkIssue).slice(0, 5);
    const readyCount = ready.length;
    const readyList = ready.map(i => `  [${i.id}] (P${i.priority ?? '?'}) ${i.title}`).join('\n');

    if (readyList) {
      process.stdout.write(
        `## Beads — No Claimed Work\n\n` +
        `No in_progress issue in \`${projectName}\`. Ready (unblocked) work:\n\n` +
        readyList + `\n\n` +
        `**Before changing any code:** ask the user which to claim, or offer to invoke the beads \`task-agent\` to autonomously work the queue. ` +
        `Claim atomically with \`bd update <id> --claim\`. Do not start coding without a claimed issue.\n` + age
      );
      // Multi-line banner showing top ready issues with priority.
      const bannerLines = ready.slice(0, 5).map(i =>
        `• [P${i.priority ?? '?'} ${i.id}] ${trunc(i.title, TITLE_MAX - 6)}`
      );
      process.stderr.write(banner(
        projectName,
        `0 in progress · ${readyCount} ready · ${openCount} open`,
        bannerLines,
        `Claim one with: bd update <id> --claim`
      ));
    } else {
      process.stdout.write(
        `## Beads — No Ready Work\n\n` +
        `\`${projectName}\` has no in_progress and no ready issues.\n\n` +
        `**Before changing any code:** ask the user what to work on. Once they answer, \`bd create "<title>" --design "<how + trade-off>" --acceptance "<verifiable outcomes>"\` and \`bd update <id> --claim\`. ` +
        `Do not invent work or start coding without a claimed issue.\n` + age
      );
      process.stderr.write(banner(
        projectName,
        `Queue empty · ${openCount} open total`,
        [],
        `What should we work on? bd create "..." --design ... --acceptance ... then --claim`
      ));
    }

    process.exit(0);
  } catch (e) {
    log.error(HOOK, `crash: ${e.message}`);
    process.exit(0);
  }
});
