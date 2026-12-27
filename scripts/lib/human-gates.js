'use strict';
// human-gates — pure logic over `bd list --all --include-gates --json` rows:
// which open human gates stand between an issue and being started.
//
// bd hides a gated issue (and its children) from `bd ready`, but
// `bd update <id> --claim` still succeeds on one (bd 1.4.2, 2026-12-27), so the
// claim gate asks this module before letting a claim through.

function isOpenHumanGate(i) {
  return !!i && i.issue_type === 'gate' && i.await_type === 'human' && i.status !== 'closed';
}

// Walks up parents and across `blocks` edges. A closed blocker holds nothing,
// so its own blockers are not followed.
function openHumanGatesFor(id, issues) {
  const byId = new Map((Array.isArray(issues) ? issues : []).map((i) => [i.id, i]));
  const seen = new Set();
  const gates = [];
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift();
    if (seen.has(cur)) continue;
    seen.add(cur);
    const issue = byId.get(cur);
    if (!issue) continue;
    if (cur !== id && issue.status === 'closed') continue;
    if (isOpenHumanGate(issue)) { gates.push(issue); continue; }
    for (const d of issue.dependencies || []) {
      if (d.type === 'blocks' || d.type === 'parent-child') queue.push(d.depends_on_id);
    }
  }
  return gates;
}

// The step a gate holds, for a message a person can read ("Gate: human" is the
// title bd gives every gate).
function gatedStep(gateId, issues) {
  return (Array.isArray(issues) ? issues : []).find((i) =>
    (i.dependencies || []).some((d) => d.type === 'blocks' && d.depends_on_id === gateId)) || null;
}

module.exports = { isOpenHumanGate, openHumanGatesFor, gatedStep };
