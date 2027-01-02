// ready-work.js
// Which issues can be started, worked out from a list of issues, the way `bd ready`
// does it: open, not behind an unfinished issue, parent not behind one either.
// It lets one bd call, or none, answer what used to take two. Checked against
// `bd ready` 1.5.1: same 22 issues in the same order in this repo, and the same
// with gates, deferred, blocked and nested issues (cp-aek8.18).
'use strict';

const BLOCKS = new Set(['blocks', 'conditional-blocks', 'waits-for']);
// Made by bd commands, never work to pick up.
const SYSTEM_TYPES = new Set(['gate', 'message', 'molecule', 'event']);

/** `issues` must hold every unfinished issue, gates included: a blocker that is
 *  not in it counts as finished. */
function readyWork(issues, now = Date.now()) {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const seen = new Map();
  const blocked = (issue) => {
    if (seen.has(issue.id)) return seen.get(issue.id);
    seen.set(issue.id, false); // a parent loop ends here
    const result = (issue.dependencies || []).some((d) => {
      const other = byId.get(d.depends_on_id);
      if (!other || other.status === 'closed') return false;
      return BLOCKS.has(d.type) || (d.type === 'parent-child' && blocked(other));
    });
    seen.set(issue.id, result);
    return result;
  };
  return issues
    .filter((i) => i.status === 'open' && !SYSTEM_TYPES.has(i.issue_type)
      && !(i.defer_until && Date.parse(i.defer_until) > now) && !blocked(i))
    .sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9) || (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0));
}

module.exports = { readyWork, SYSTEM_TYPES };
