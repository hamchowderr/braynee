// beads-claim-sync.js
// Hook: PostToolUse and PostToolUseFailure (Bash|PowerShell) — after `bd update <id> --claim` (or
// --status in_progress, or bd ready --claim) succeeds, stamp the claim with this
// thread's token, publish it to the Dolt remote, and say so when another thread
// got there first. Why: hooks/lib/claim-sync.js. The other half, the sync and
// check before the claim, is in beads-claim-gate.js.
//
// `bd update x --claim && npm test` is reported as a failed command when only the
// tests failed, and its claim still stands. So after a failure the issues are read
// back: one the gate let through and that is now in progress was claimed here.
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
  const text = [r.stdout, r.output, raw && raw.error].filter((s) => typeof s === 'string').join('\n');
  const ids = [...text.matchAll(/(?:^|\n)\s*[✓✔]\s*(?:Claimed|Updated)(?: issue)?:?\s+(\S+)/gi)].map((m) => m[1]);
  const json = [...text.matchAll(/"id"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
  return [...new Set(ids.length ? ids : json.slice(0, 1))].filter((id) => ID_RE.test(id));
}

// Returns { lost: [ids], mine: [ids], confirmed, remote }. `confirmed` is false whenever
// the outcome could not be checked, including when the time budget ran out.
async function settle(asked, cwd, tokens, note, actor, budget, failed) {
  const before = note.before || {};
  const lost = [];
  let ids = asked;
  const remote = C.remoteState(cwd, budget, (note.remotes || {})[cwd]);
  const result = (confirmed) => ({ lost, confirmed, remote, mine: ids.filter((id) => !lost.includes(id)) });
  // Who holds it, and this session's token if nobody does, with no other session in between.
  const settled = await C.inTurn(asked, tokens, budget, async () => {
    let now = await C.show(asked, cwd, budget);
    if (!now) return null;
    if (failed) {
      now = now.filter((i) => i.status === 'in_progress');
      ids = now.map((i) => i.id);
    }
    lost.push(...now.filter((i) => C.lostTo(i, tokens, before[i.id])).map((i) => i.id));
    const { mine } = result();
    // --sandbox: no background push; the push below is the one that counts.
    const marked = mine.map((id) => C.bd(`--actor ${actor} --sandbox update ${id} --set-metadata ${C.TOKEN_KEY}=${tokens.own}`, cwd, budget));
    return marked.some((r) => r.code !== 0) ? null : mine;
  });
  if (!settled) return result(false);
  const mine = settled;
  if (!mine.length) return result(true);
  if (remote !== 'yes') return result(remote === 'none');
  if (C.bd('dolt push', cwd, budget).code === 0) return result(true);

  // Refused: someone published since the gate's pull. When that pull worked, an
  // issue can only conflict if it was changed there in the seconds since, so
  // taking the published side of a conflict gives up this claim and no older edit.
  const got = C.bd(`dolt pull${note.synced ? ' --strategy theirs' : ''}`, cwd, budget).code === 0;
  const after = got ? await C.show(mine, cwd, budget) : null;
  if (!after) return result(false);
  lost.push(...after.filter((i) => C.lostTo(i, tokens)).map((i) => i.id));
  if (lost.length === ids.length) return result(true);
  return result(C.bd('dolt push', cwd, budget).code === 0);
}

async function main() {
  try {
    if ((process.env.BRAYNEE_CLAIM_GATE || '').toLowerCase() === 'off') return;
    const p = await payload.read();
    if (p.tool !== 'Bash' && p.tool !== 'PowerShell') return;
    const claims = parseClaims(String(p.toolInput.command || ''), p.cwd);
    const failed = p.event === 'PostToolUseFailure';
    if (!claims.length || (!failed && !bdSucceeded(p.raw))) return;
    const tokens = C.tokensFor(p.raw);
    if (!tokens) return;

    const note = C.takeNote(tokens, p.raw.duration_ms);
    const budget = makeBudget(C.BUDGET_MS);
    const lost = [];
    let unconfirmed = null;
    for (const c of claims) {
      const ids = (c.kind === 'ready' ? idsFromOutput(p.raw) : c.ids)
        .filter((id) => ID_RE.test(id) && (!failed || c.kind === 'ready' || id in (note.before || {})));
      if (!ids.length) continue;
      const r = await settle(ids, c.dir || p.cwd, tokens, note, actorFor(p.raw), budget, failed);
      lost.push(...r.lost);
      // Which parts of a failed command ran is unknown, so a push in it is not counted.
      recordClaims(tokens, r.mine, c.dir || p.cwd, p.raw.transcript_path, failed ? '' : p.toolInput.command);
      if (!r.confirmed && unconfirmed !== 'yes') unconfirmed = r.remote;
    }
    if (lost.length) {
      log.warn(HOOK, `claim lost: ${lost.join(', ')}`);
      payload.emitContext(C.lostMessage([...new Set(lost)]), p.event || 'PostToolUse');
    } else if (unconfirmed) {
      log.warn(HOOK, `claim not confirmed (remote: ${unconfirmed})`);
      payload.emitContext(C.unconfirmedMessage(unconfirmed, tokens), p.event || 'PostToolUse');
    }
  } catch (e) {
    log.error(HOOK, `crash: ${e.message}`);
  }
}

if (require.main === module) main();

module.exports = { idsFromOutput };
