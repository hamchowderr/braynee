'use strict';
// prd-seed-core — pure (no I/O, no bd) logic for prd-seed.mjs, extracted so it
// is unit-testable by bin/braynee-self-test §7 (scripts/lib/*.test.js).
//
// Responsibilities:
//   - parseAcceptanceCriteria(body): PRD "## Acceptance Criteria" → items
//     (priority, title, description, milestone, after[]). Supports an optional
//     per-line gating annotation: `{after: <slug>[, <slug>]}` (alias
//     `{blocked-by: ...}`) — cp-9f2.3.
//   - buildDodItems(...): the standard "Quality and Deploy" (DoD) milestone,
//     sourced from ~/.claude/rules/shipping.md + testing.md, so the
//     definition-of-done becomes beads on every project — cp-9f2.4.
//   - computeDependencyEdges(items): gating → dep edges so `bd ready` enforces
//     order (scaffold → build → test → deploy) — cp-9f2.3.

const fs = require('node:fs');
const path = require('node:path');

const DOD_MILESTONE = 'Quality and Deploy';

// One PRD frontmatter value: drop an unquoted trailing `# comment`, unquote,
// then coerce true/false/integers. Without the comment strip,
// `dod: false  # note` reads as the truthy string "false  # note" (cp-wgne).
function parseFrontmatterValue(raw) {
  let v = String(raw).trim();
  if (!/^["']/.test(v)) v = v.replace(/\s+#.*$/, '').trim();
  v = v.replace(/^["'](.*)["']$/, '$1');
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) return parseInt(v, 10);
  return v;
}

// Milestone names match case-insensitively with `&` read as `and`, so a PRD
// that authors "Quality & Deploy" counts as defining the DoD milestone.
function sameMilestone(a, b) {
  const norm = s => String(s || '').replace(/\s*&\s*/g, ' and ').replace(/\s+/g, ' ').trim().toLowerCase();
  return norm(a) === norm(b);
}

// Stable key for an item, used to reference it from an `after:` annotation and
// to dedupe dep edges. Slug of the title — lowercase, alnum-runs → '-'.
function itemKey(title) {
  return String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

// Pull a trailing `{after: a, b}` / `{blocked-by: a}` annotation off a criterion
// line's tail, returning { after: string[], rest: <tail without annotation> }.
function extractAnnotation(tail) {
  const after = [];
  const cleaned = String(tail || '').replace(/\{\s*(?:after|blocked-by)\s*:\s*([^}]+)\}/gi, (_, refs) => {
    for (const r of refs.split(',')) {
      const k = itemKey(r);   // slugifies, so a multi-word title ref survives as one key
      if (k) after.push(k);
    }
    return '';
  });
  return { after, rest: cleaned };
}

function parseAcceptanceCriteria(body) {
  const m = String(body).match(/##\s+Acceptance Criteria\s*\n([\s\S]*?)(?=\n##\s+|\n*$)/i);
  if (!m) return [];
  const lines = m[1].split('\n');
  const items = [];
  let currentMilestone = null;
  for (const line of lines) {
    const milestoneMatch = line.match(/^###\s+Milestone:\s+(.+?)\s*$/);
    if (milestoneMatch) { currentMilestone = milestoneMatch[1].trim(); continue; }
    // `- [ ] **[P1] Title** — description {after: slug}` — the tail (group 3)
    // is everything after the bold title and may carry a desc and/or annotation.
    const itemMatch = line.match(/^\s*-\s+\[\s\]\s+\*\*\[(P[0-3])\]\s+(.+?)\*\*\s*(.*)$/);
    if (!itemMatch) continue;
    const { after, rest } = extractAnnotation(itemMatch[3]);
    const description = rest.replace(/^\s*[—-]\s*/, '').trim();
    items.push({
      priority: itemMatch[1],
      title: itemMatch[2].trim(),
      description,
      milestone: currentMilestone,
      after,
    });
  }
  return items;
}

// The canonical DoD milestone. Mirrors ~/.claude/rules/shipping.md phases
// + testing.md tiers; keep in sync if those rules change. Returns [] when
// the shipping rule is absent (cp-9f2.4 DEPENDS ON it existing) so the
// caller can warn + skip rather than inject an unsourced DoD.
//
// The first item is `gated: true` (waits on the prior feature milestone); the
// rest chain via `after` so the whole milestone runs last, in order.
// Rule file names for the DoD source, current name first; the old name is still
// found on machines that have not renamed it.
const SHIPPING_RULE_NAMES = ['shipping.md', 'ship-pipeline.md'];

// First existing shipping rule in rulesDir, or null.
function findShippingRule(rulesDir, exists = fs.existsSync) {
  for (const name of SHIPPING_RULE_NAMES) {
    const p = path.join(rulesDir, name);
    if (exists(p)) return p;
  }
  return null;
}

function buildDodItems({ shipPipelinePath, exists } = {}) {
  const present = typeof exists === 'function'
    ? !!exists(shipPipelinePath)
    : (shipPipelinePath ? fs.existsSync(shipPipelinePath) : false);
  if (!present) return [];

  const src = '(DoD; source: ~/.claude/rules/shipping.md + testing.md)';
  const K = (t) => itemKey(t);
  const lint = 'Lint/format clean (biome check)';
  const tier1 = 'Tier-1 tests green (Vitest + Supertest, AIMock)';
  const e2e = 'E2E green (Playwright + AIMock)';
  const ci = 'CI green on PR (full tiers with AIMock)';
  const preview = 'Preview deploy live, URL captured';

  return [
    { priority: 'P1', title: lint,
      description: `biome check passes with no errors (shipping phase 1). ${src}`,
      milestone: DOD_MILESTONE, after: [], gated: true },
    { priority: 'P1', title: tier1,
      description: `npm test green: Vitest + Supertest fully mocked, AIMock at the LLM boundary (testing Tier 1; shipping phase 2). ${src}`,
      milestone: DOD_MILESTONE, after: [K(lint)] },
    { priority: 'P2', title: e2e,
      description: `npm run test:e2e green against a running app, AIMock serving LLM calls (testing E2E). ${src}`,
      milestone: DOD_MILESTONE, after: [K(tier1)] },
    { priority: 'P1', title: ci,
      description: `GitHub Actions runs Vitest + Supertest + Playwright with AIMock (reuse the block from the project's own ci.yml or template; the image takes -f <fixtures>); green on the PR (shipping phase 6). ${src}`,
      milestone: DOD_MILESTONE, after: [K(tier1)] },
    { priority: 'P1', title: preview,
      description: `Push the feature branch → Vercel preview deploy; capture the preview URL. Env vars set across prod/preview/dev via Infisical/Agent Vault (phase 5). DONE = CI green + preview live (shipping phase 7). Production promotion stays human-gated — NOT part of this. ${src}`,
      milestone: DOD_MILESTONE, after: [K(ci)] },
  ];
}

// Given the ordered item list, compute dependency edges so `bd ready` enforces
// order. Two gating sources (cp-9f2.3):
//   1. per-item `after:` annotation → this item depends-on the referenced item;
//   2. `gated: true` item → depends-on every item of the immediately-preceding
//      milestone (document order). Transitively chains scaffold→build→test→deploy.
// Returns [{ fromTitle, toTitle, reason }] (deduped). `fromTitle` depends on
// (is blocked by) `toTitle`.
function computeDependencyEdges(items) {
  const byKey = new Map();
  for (const it of items) byKey.set(itemKey(it.title), it);

  // Milestones in first-seen order, with their member items.
  const order = [];
  const groups = new Map();
  for (const it of items) {
    const ms = it.milestone || '';
    if (!groups.has(ms)) { groups.set(ms, []); order.push(ms); }
    groups.get(ms).push(it);
  }
  const prevMilestoneOf = (ms) => {
    const i = order.indexOf(ms);
    return i > 0 ? order[i - 1] : null;
  };

  const edges = [];
  const seen = new Set();
  const push = (fromTitle, toTitle, reason) => {
    if (!toTitle || fromTitle === toTitle) return;
    const sig = `${fromTitle}\x00${toTitle}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    edges.push({ fromTitle, toTitle, reason });
  };

  for (const it of items) {
    for (const ref of it.after || []) {
      const dep = byKey.get(ref);
      if (dep) push(it.title, dep.title, 'after-annotation');
    }
    if (it.gated) {
      const prev = prevMilestoneOf(it.milestone || '');
      if (prev !== null) for (const dep of groups.get(prev)) push(it.title, dep.title, 'milestone-gate');
    }
  }
  return edges;
}

// The acceptance field of a seeded issue. With `validation.on-create: error`
// (braynee's default for a new repo) bd refuses a task that has no Acceptance
// Criteria, so a bare seed would create nothing. The PRD line IS an acceptance
// criterion, so it is recorded as one, verbatim.
//
// The prefix marks the issue as seeded but not yet enriched. beads-enricher
// treats an issue whose acceptance still starts with it as a stub to author;
// once a human or the enricher rewrites the acceptance, the prefix is gone and
// the issue is left alone.
const SEEDED_ACCEPTANCE_PREFIX = 'PRD criterion (seeded, not yet enriched): ';

function seededAcceptance(item) {
  const desc = (item && item.description) ? ` — ${item.description}` : '';
  return `${SEEDED_ACCEPTANCE_PREFIX}${item.title}${desc}`;
}

// PRD criteria vs the issues labelled for that PRD, matched by title.
//   missing  criteria with no issue
//   stubs    open issues nobody has written up (seeded acceptance, or no Design)
//   extra    issues that match no criterion; the injected DoD set is expected
function coverage(criteria, issues) {
  const norm = (t) => String(t || '').trim();
  const list = Array.isArray(issues) ? issues : [];
  const titles = new Set(list.map((i) => norm(i.title)));
  const wanted = new Set(criteria.map((c) => norm(c.title)));
  const dod = new Set(buildDodItems({ exists: () => true, shipPipelinePath: 'x' }).map((d) => d.title));
  return {
    missing: [...wanted].filter((t) => !titles.has(t)),
    stubs: list.filter((i) => i.status !== 'closed' && (!norm(i.design) || !norm(i.acceptance_criteria)
      || String(i.acceptance_criteria).startsWith(SEEDED_ACCEPTANCE_PREFIX))),
    extra: list.filter((i) => !wanted.has(norm(i.title)) && !dod.has(norm(i.title))),
  };
}

// Which project-recipe step an item belongs under: the PRD's first milestone is
// the first feature, everything after it waits.
function flowFor(item, items) {
  return (item.milestone || '') === ((items[0] || {}).milestone || '') ? 'flow:first' : 'flow:rest';
}

// Later milestones big enough to be an epic. A milestone of one issue is just
// that issue.
function epicMilestones(items) {
  const count = new Map();
  for (const i of items) {
    if (i.milestone && flowFor(i, items) === 'flow:rest') count.set(i.milestone, (count.get(i.milestone) || 0) + 1);
  }
  return [...count].filter(([, n]) => n > 1).map(([m]) => m);
}

module.exports = {
  epicMilestones,
  coverage,
  flowFor,
  SEEDED_ACCEPTANCE_PREFIX,
  seededAcceptance,
  DOD_MILESTONE,
  parseFrontmatterValue,
  sameMilestone,
  itemKey,
  extractAnnotation,
  parseAcceptanceCriteria,
  buildDodItems,
  findShippingRule,
  SHIPPING_RULE_NAMES,
  computeDependencyEdges,
};
