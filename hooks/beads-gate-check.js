// beads-gate-check.js
// Hook: Stop and SessionStart — moves beads async gates along and says what
// happened. If the project's beads has any OPEN gates, run `bd gate discover`
// (fills gh:run await_ids by branch/SHA/time) then `bd gate check`, which closes
// any whose condition is met (gh:run/gh:pr completed, timer elapsed, bead closed).
//
// Claude is told three things, each once per session:
//   opened  — the work behind a gate can start
//   failed  — a PR closed without merging, or a run failed. bd leaves the gate
//             open and the work stuck, so silence here looks like still waiting.
//   waiting — a human gate is the only thing left in front of a step
// At SessionStart everything current is reported, because nothing checks gates
// while no session is open and a compaction loses what was said before.
//
// Output goes through emitContext: on Stop, Claude Code drops plain stdout.
// additionalContext on Stop continues the turn, so the once-per-session record is
// also what stops a gate that stays failed from looping.
//
// Never hard-blocks (exit 0 always). Cheap: the `bd gate list` pre-check means
// the (possibly network-bound) discover/check only run when gates actually exist.
// Gates on the SESSION's beads root (anchored at SessionStart), detected
// structurally, so a pure vault session never touches global beads state.
// cp-mls / cp-8d9.

const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findCodeRoot, findBeadsRoot, sessionDir } = require(path.join(__dirname, 'lib', 'is-code-context.js'));
const { makeBudget } = require(path.join(__dirname, 'lib', 'time-budget.js'));
const { emitContext } = require(path.join(__dirname, 'lib', 'hook-payload.js'));
const bdJson = require(path.join(__dirname, 'lib', 'bd-json.js'));

// ── Pure helpers (exported for the unit test) ────────────────────────────────

// `bd gate check` prints one line per gate:
//   ✓ <id>: resolved - <reason>
//   ⚠ <id>: ESCALATE - <reason>
// Its --json form has only the totals, so the lines are what names the gate.
function parseCheck(out) {
  const opened = [], failed = [];
  for (const line of String(out || '').split(/\r?\n/)) {
    const m = line.match(/^\W*([\w.-]+): (resolved|ESCALATE) - (.+)$/);
    if (m) (m[2] === 'resolved' ? opened : failed).push({ id: m[1], reason: m[3].trim() });
  }
  return { opened, failed };
}

// Steps whose only remaining blockers are human gates. A step still blocked by
// other work is not waiting on the owner yet.
function waitingOnOwner(gates, blocked) {
  const human = new Set((gates || []).filter(g => g.await_type === 'human').map(g => g.id));
  return (blocked || [])
    .filter(i => (i.blocked_by || []).length > 0 && i.blocked_by.every(id => human.has(id)))
    .map(i => ({ id: i.blocked_by[0], reason: `${i.title} [${i.id}]` }));
}

const keyOf = (kind, e) => `${kind}:${e.id}:${e.reason}`;

// Drop what this session was already told.
function onlyNew(events, seen) {
  const out = {};
  for (const kind of Object.keys(events)) out[kind] = events[kind].filter(e => !seen.includes(keyOf(kind, e)));
  return out;
}

function message({ opened = [], failed = [], waiting = [] }) {
  const list = a => a.map(e => `- ${e.id}: ${e.reason}`).join('\n');
  const parts = [];
  if (failed.length) parts.push(`Failed. The work behind these stays stuck until it is fixed or the gate is replaced:\n${list(failed)}`);
  if (waiting.length) parts.push(`Waiting on the owner. Only they can open these:\n${list(waiting)}`);
  if (opened.length) parts.push(`Opened. The work behind these can start (\`bd ready\`):\n${list(opened)}`);
  if (!parts.length) return '';
  return `## Beads gates\n${parts.join('\n\n')}\n\nThe owner has not seen this. Tell them in plain words what changed and whether they need to do anything.`;
}

module.exports = { parseCheck, waitingOnOwner, onlyNew, message, keyOf };

// ── Hook body (only when run directly) ───────────────────────────────────────
if (require.main === module) {
  // cp-szoa: hooks.json gives this 15s. Every call spends one budget, so a slow
  // one costs the later checks instead of getting the whole hook killed.
  const budget = makeBudget(12_000);

  function run(cmd, cwd) {
    const timeout = budget.allow(10_000);
    if (timeout === null) return null;
    try {
      return execSync(cmd, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, cwd }).trim();
    } catch { return null; }
  }
  const list = (cmd, cwd) => { try { return bdJson.parseList(run(cmd, cwd)) || []; } catch { return []; } };

  function stateFile(sessionId) {
    const dir = path.join(os.homedir(), '.cache', 'braynee');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { return null; }
    return path.join(dir, `gates-told-${String(sessionId || 'default').replace(/[^\w-]/g, '')}.json`);
  }

  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    try {
      let data = {};
      if (input) { try { data = JSON.parse(input); } catch { data = {}; } }
      const event = data.hook_event_name === 'SessionStart' ? 'SessionStart' : 'Stop';

      const codeRoot = findCodeRoot(sessionDir(data));
      if (!codeRoot) process.exit(0);
      const cwd = findBeadsRoot(codeRoot); // excludes global ~/.beads
      if (!cwd) process.exit(0);

      // Cheap pre-check: only spend discover/check when this repo has open gates.
      const gates = list('bd gate list --json', cwd);
      if (!gates.length) process.exit(0);

      let checked = '';
      if (gates.some(g => g.await_type !== 'human')) {
        if (gates.some(g => g.await_type === 'gh:run' && !g.await_id)) run('bd gate discover', cwd);
        checked = run('bd gate check', cwd);
      }
      const events = { ...parseCheck(checked), waiting: waitingOnOwner(gates, list('bd blocked --json', cwd)) };

      const file = stateFile(data.session_id);
      let seen = [];
      try { seen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first report this session */ }
      if (!Array.isArray(seen)) seen = [];
      const fresh = event === 'SessionStart' ? events : onlyNew(events, seen);
      const text = message(fresh);
      if (!text) process.exit(0);

      for (const kind of Object.keys(fresh)) for (const e of fresh[kind]) seen.push(keyOf(kind, e));
      // Without a record, Stop would repeat itself forever: say nothing instead.
      try { fs.writeFileSync(file, JSON.stringify([...new Set(seen)])); } catch { if (event === 'Stop') process.exit(0); }
      emitContext(text, event);
    } catch { /* a reminder must never break the turn */ }
  });
}
