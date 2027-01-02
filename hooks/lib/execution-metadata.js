'use strict';

// execution-metadata.js — the values beads documents for an issue's execution
// metadata (beads docs, core-concepts/metadata), and how braynee's own earlier
// values translate to them. The docs scale names no agent tool, so an issue
// written in one tool can be run from another.
//
// The docs have no value for "a person closes this" or "plan only". Those two
// are labels: needs-review and needs-plan.

const VALUES = {
  execution_agent_type: ['explorer', 'worker', 'mixed'],
  execution_suggested_model: null, // any model name: the docs read it as a capability tier
  execution_reasoning_effort: ['low', 'medium', 'high', 'xhigh'],
  execution_mode: ['local', 'delegated', 'staged'],
};
const REQUIRED = Object.keys(VALUES);

const OLD_MODES = {
  autonomous: { value: 'local' },
  review: { value: 'local', label: 'needs-review' },
  plan: { value: 'local', label: 'needs-plan' },
};
const READ_ONLY_AGENTS = new Set(['explore', 'plan', 'braynee:beads-auditor', 'braynee:knowledge-researcher']);

const text = (v) => (v === undefined || v === null ? '' : String(v).trim());

/** The docs value for an old one: { value, label? }, or null when it isn't an old value. */
function fromOld(key, value) {
  const v = text(value);
  if (!v || !VALUES[key] || VALUES[key].includes(v)) return null;
  if (key === 'execution_mode') return Object.hasOwn(OLD_MODES, v) ? OLD_MODES[v] : null;
  // Agent type used to be any agent's name, so every other word is an old value.
  if (key === 'execution_agent_type') return { value: READ_ONLY_AGENTS.has(v.toLowerCase()) ? 'explorer' : 'worker' };
  return null;
}

/** 'ok' | 'missing' | 'old' | 'unknown'. A shell variable can't be read here, so it is trusted. */
function check(key, value) {
  const v = text(value);
  if (!v) return 'missing';
  if (!VALUES[key] || VALUES[key].includes(v) || v.startsWith('$')) return 'ok';
  return fromOld(key, v) ? 'old' : 'unknown';
}

/** What an issue's metadata needs to reach the docs values: { set: {key: value}, labels: [] }. */
function convert(metadata) {
  const set = {};
  const labels = [];
  for (const key of REQUIRED) {
    const now = fromOld(key, (metadata || {})[key]);
    if (!now) continue;
    set[key] = now.value;
    if (now.label) labels.push(now.label);
  }
  return { set, labels };
}

/** The bd arguments that apply a conversion, or '' when there is nothing to change. */
function updateArgs({ set, labels }) {
  return [...Object.entries(set).map(([k, v]) => `--set-metadata ${k}=${v}`), ...labels.map((l) => `--add-label ${l}`)].join(' ');
}

module.exports = { VALUES, REQUIRED, check, convert, updateArgs };
