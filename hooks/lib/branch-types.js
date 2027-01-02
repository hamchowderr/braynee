// branch-types.js — the branch prefixes braynee accepts, and the one a beads
// issue gets. Shared by branch-name-check and beads-claim-to-branch so the
// second never creates a name the first objects to (cp-5qhf).

'use strict';

// Conventional commit types, plus `feature` (the long form of `feat`), `hotfix`
// and `spike` (a time-boxed investigation).
const BRANCH_TYPES = ['feat', 'feature', 'fix', 'chore', 'hotfix', 'refactor', 'docs', 'test', 'spike'];

const BY_ISSUE_TYPE = {
  bug: 'fix', feature: 'feat', epic: 'feat', task: 'chore', chore: 'chore', decision: 'docs', spike: 'spike',
};

/** A label naming a branch type wins; otherwise the issue type decides. */
function branchTypeFor(issue) {
  const { issue_type: type, labels } = issue || {};
  const label = (Array.isArray(labels) ? labels : []).map((l) => String(l).toLowerCase())
    .find((l) => BRANCH_TYPES.includes(l));
  return label || BY_ISSUE_TYPE[String(type || '').toLowerCase()] || 'feat';
}

module.exports = { BRANCH_TYPES, branchTypeFor };
