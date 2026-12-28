// beads-claim-sync.js
// Hook: PostToolUse (Bash|PowerShell) — after `bd update <id> --claim` (or
// --status in_progress, or bd ready --claim) succeeds, stamp the claim with this
// thread's token, publish it to the Dolt remote, and say so when another thread
// got there first. Why: hooks/lib/claim-sync.js. The other half, the sync and
// check before the claim, is in beads-claim-gate.js.
//
// Self-gates in JS: exits before bd is spawned unless the command claims.
// Escape hatch: BRAYNEE_CLAIM_GATE=off.

'use strict';

const path = require('path');
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const payload = require(path.join(__dirname, 'lib', 'hook-payload.js'));
const { bdSucceeded } = require(path.join(__dirname, 'lib', 'bd-command-result.js'));
const { actorFor } = require(path.join(__dirname, 'lib', 'bd-actor.js'));
const { makeBudget } = require(path.join(__dirname, 'lib', 'time-budget.js'));
const C = require(path.join(__dirname, 'lib', 'claim-sync.js'));
const { recordClaims } = require(path.join(__dirname, 'lib', 'landing.js'));
const { parseClaims, ID_RE } = require(path.join(__dirname, 'beads-claim-gate.js'));

const HOOK = 'beads-claim-sync';

// bd ready --claim names the issue only in its output.
function idsFromOutput(raw) {
  const r = (raw && raw.tool_response) || {};
  const text = [r.stdout, r.output].filter((s) => typeof s === 'string').join('\n');
  const ids = [...text.matchAll(/(?:^|\n)\s*[✓✔]\s*(?:Claimed|Updated)(?: issue)?:?\s+(\S+)/gi)].map((m) => m[1]);
  const json = [...text.matchAll(/"id"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
  return [...new Set(ids.length ? ids : json.slice(0, 1))].filter((id) => ID_RE.test(id));
}

// Returns { lost: [ids], published }. `published` is false whenever the outcome
// could not be confirmed, including when the time budget ran out.
function settle(ids, cwd, tokens, note, actor, budget) {
  const before = note.before || {};
  const now = C.show(ids, cwd, budget);
  if (!now) return { lost: [], published: false };
  const lost = now.filter((i) => C.lostTo(i, tokens, before[i.id])).map((i) => i.id);
  const mine = ids.filter((id) => !lost.includes(id));
  if (!mine.length) return { lost, published: true };

  // --sandbox: no background push; the push below is the one that counts.
  const marked = mine.map((id) => C.bd(`--actor ${actor} --sandbox update ${id} --set-metadata ${C.TOKEN_KEY}=${tokens.own}`, cwd, budget));
  if (marked.some((r) => r.code !== 0)) return { lost, published: false };
  if (!C.hasRemote(cwd, budget)) return { lost, published: true };
  if (C.bd('dolt push', cwd, budget).code === 0) return { lost, published: true };

  // Refused: someone published since the gate's pull. When that pull worked, an
  // issue can only conflict if it was changed there in the seconds since, so
  // taking the published side of a conflict gives up this claim and no older edit.
  const got = C.bd(`dolt pull${note.synced ? ' --strategy theirs' : ''}`, cwd, budget).code === 0;
  const after = got ? C.show(mine, cwd, budget) : null;
  if (!after) return { lost, published: false };
  lost.push(...after.filter((i) => C.lostTo(i, tokens)).map((i) => i.id));
  if (lost.length === ids.length) return { lost, published: true };
  return { lost, published: C.bd('dolt push', cwd, budget).code === 0 };
}

async function main() {
  try {
    if ((process.env.BRAYNEE_CLAIM_GATE || '').toLowerCase() === 'off') return;
    const p = await payload.read();
    if (p.tool !== 'Bash' && p.tool !== 'PowerShell') return;
    const claims = parseClaims(String(p.toolInput.command || ''), p.cwd);
    if (!claims.length || !bdSucceeded(p.raw)) return;
    const tokens = C.tokensFor(p.raw);
    if (!tokens) return;

    const note = C.takeNote(tokens);
    const budget = makeBudget(C.BUDGET_MS);
    const lost = [];
    let published = true;
    for (const c of claims) {
      const ids = (c.kind === 'ready' ? idsFromOutput(p.raw) : c.ids).filter((id) => ID_RE.test(id));
      if (!ids.length) continue;
      const r = settle(ids, c.dir || p.cwd, tokens, note, actorFor(p.raw), budget);
      lost.push(...r.lost);
      recordClaims(tokens, ids.filter((id) => !r.lost.includes(id)), c.dir || p.cwd, p.raw.transcript_path, p.toolInput.command);
      published = published && r.published;
    }
    if (lost.length) {
      log.warn(HOOK, `claim lost: ${lost.join(', ')}`);
      payload.emitContext(C.lostMessage([...new Set(lost)]), 'PostToolUse');
    } else if (!published) {
      log.warn(HOOK, 'claim not published');
      payload.emitContext(`braynee: could not confirm this claim on the Dolt remote, so another thread may hold it too. Before starting work, run \`bd sync\`, then \`bd show <id> --json\`. It is yours only if the sync succeeds and metadata.${C.TOKEN_KEY} is ${tokens.own}; otherwise pick another issue.`, 'PostToolUse');
    }
  } catch (e) {
    log.error(HOOK, `crash: ${e.message}`);
  }
}

if (require.main === module) main();

module.exports = { idsFromOutput };
