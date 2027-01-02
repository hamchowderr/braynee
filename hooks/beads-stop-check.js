// beads-stop-check.js
// Hook: Stop — when this thread has pushed work or opened a pull request and
// still holds the issue it claimed, tell it once so the issue is closed or left
// with a note. How that is detected: hooks/lib/landing.js.
//
// Claude does not see a Stop hook's plain stdout, only additionalContext (checked
// on Claude Code 2.1.358). That continues the turn, so it is sent once per claim,
// and never while a Stop hook is already continuing the turn.
// Escape hatch: BRAYNEE_LANDING_CHECK=off.

'use strict';

const path = require('path');
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const payload = require(path.join(__dirname, 'lib', 'hook-payload.js'));
const { makeBudget } = require(path.join(__dirname, 'lib', 'time-budget.js'));
const C = require(path.join(__dirname, 'lib', 'claim-sync.js'));
const L = require(path.join(__dirname, 'lib', 'landing.js'));

const HOOK = 'beads-stop-check';

async function main() {
  try {
    if ((process.env.BRAYNEE_LANDING_CHECK || '').toLowerCase() === 'off') return;
    const { raw } = await payload.read();
    const tokens = C.tokensFor(raw);
    if (!tokens || raw.stop_hook_active || !raw.transcript_path) return;
    const claims = L.claimsOf(tokens);
    if (!Object.keys(claims).length) return;

    const budget = makeBudget(C.BUDGET_MS);
    const held = [];
    for (const [id, claim] of Object.entries(claims)) {
      const { lines, next } = L.readSince(raw.transcript_path, claim.from);
      const state = L.landingState(lines, id, claim.state);
      if (state === 'none') { claim.from = next; continue; }
      if (state === 'shipped') {
        const issues = await C.show([id], claim.dir, budget);
        if (!issues) continue; // bd could not say: look again when the next turn ends
        held.push(...issues.filter((i) => i.status === 'in_progress' && tokens.accepted.includes(C.tokenOf(i))));
      }
      delete claims[id];
    }
    // Unsaved means it would repeat every turn, so stay quiet instead.
    if (!L.saveClaims(tokens, claims)) { log.warn(HOOK, 'could not save the claim record'); return; }
    if (held.length) payload.emitContext(L.landingMessage(held), 'Stop');
  } catch (e) {
    log.error(HOOK, `crash: ${e.message}`);
  }
}

main();
