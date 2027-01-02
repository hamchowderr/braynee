#!/usr/bin/env node
// prd-seed.mjs — Convert a PRD's Acceptance Criteria into bd issues.
// Usage: node prd-seed.mjs "<Name>" [--dry-run]
//
// Resolves the PRD by exact name, slug, or path. Locates the matching code
// project via the `folder:` frontmatter field. Parses the Acceptance Criteria
// section (see SKILL.md for the format).
//
// Seeding is idempotent and self-verifying:
//   - Reconciles against the target repo's actual beads (label prd:<name>):
//     creates only acceptance criteria not already persisted (match by title).
//   - Verifies persistence by re-querying the target repo — never trusts
//     `bd create` exit codes.
//   - Flips `seeded: true` (+ seeded_at/seeded_count/updated) ONLY when the
//     verified persisted count === number of acceptance criteria. A partial
//     seed leaves `seeded: false` and exits non-zero, so a re-run safely
//     fills only the gap with no duplicates. A fully-seeded re-run is a no-op.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getProjectsDir, isProjectsDirConfigured, projectRepoPath } = require('./lib/projects-root.js');
const { getVaultRoot } = require('./lib/vault-root.js');
// cp-9f2.3/.4: pure parse + DoD + dependency-edge logic (unit-tested in
// scripts/lib/prd-seed-core.test.js via bin/braynee-self-test §7).
const CORE = require('./lib/prd-seed-core.js');
// cp-s4uw: shared PRD path resolution — monolithic AND folder-form PRDs.
const PRDP = require('./lib/prd-paths.js');
const APPROVAL = require('./lib/prd-approval.js');

const VAULT = getVaultRoot();
const PRD_DIR = path.join(VAULT, '2. Areas', 'Product Manager', 'PRDs');
// Projects root: BRAYNEE_PROJECTS_DIR > BEADS_CODE_DIR > ~/code (back-compat).
const CODE_DIR = getProjectsDir();

const args = process.argv.slice(2);
if (!args[0]) {
  console.error('Usage: prd-seed.mjs "<Name>" [--dry-run]');
  process.exit(1);
}
const target = args[0];
const dryRun = args.includes('--dry-run');
const noDod = args.includes('--no-dod');

const PRIORITY_FLAG = { P0: '0', P1: '1', P2: '2', P3: '3' };

function stripBom(s) { return s.replace(/^﻿/, ''); }

// cp-s4uw: this used to return `PRDs/<Name>` unchanged when that was a
// DIRECTORY — fs.existsSync is true for directories — and the caller's
// readFileSync then died with EISDIR, so every folder-form PRD was unseedable.
// Resolution now lives in lib/prd-paths.js so seed and audit cannot drift.
function resolvePrd(target) {
  return PRDP.resolvePrdHub(target, PRD_DIR);
}

function parseFrontmatter(content) {
  const normalized = stripBom(content).replace(/\r\n/g, '\n');
  const m = normalized.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return { fm: null, fmRaw: '', body: normalized };
  const fmRaw = m[1];
  const fm = {};
  for (const line of fmRaw.split('\n')) {
    const kv = line.match(/^(\w[\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    fm[kv[1]] = CORE.parseFrontmatterValue(kv[2]);
  }
  return { fm, fmRaw, body: normalized.slice(m[0].length) };
}

// parseAcceptanceCriteria moved to ./lib/prd-seed-core.js (CORE) — it now also
// parses per-line `{after: ...}` gating annotations (cp-9f2.3).

function updateFrontmatter(content, updates) {
  const normalized = stripBom(content).replace(/\r\n/g, '\n');
  const m = normalized.match(/^(---\n)([\s\S]*?)(\n---)/);
  if (!m) return content;
  let fmBody = m[2];
  for (const [k, v] of Object.entries(updates)) {
    const re = new RegExp(`^${k}\\s*:.*$`, 'm');
    const formatted = typeof v === 'string' && v !== '' ? `${k}: "${v}"` : `${k}: ${v}`;
    if (re.test(fmBody)) fmBody = fmBody.replace(re, formatted);
    else fmBody = `${fmBody}\n${formatted}`;
  }
  return m[1] + fmBody + m[3] + normalized.slice(m[0].length);
}

// Query the TARGET repo's beads for issues actually persisted under the PRD
// label. This is the verification handle — we never trust `bd create` exit
// codes for persistence (a create can exit 0 without durably landing in a
// fresh project's shared-server/namespace state). Returns a Set of titles.
function persistedIssues(prdLabel, repoDir) {
  let out;
  try {
    out = execSync(
      `bd list -l ${JSON.stringify(prdLabel)} --all -n 0 --json`,
      { cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
  } catch (err) {
    console.error(`Failed to query target repo beads for label ${prdLabel}: ${(err.stderr?.toString() || err.message).split('\n')[0]}`);
    return null;
  }
  let parsed;
  try {
    parsed = require(path.join(import.meta.dirname, '..', 'hooks', 'lib', 'bd-json.js')).parse(out.trim() || '[]');
  } catch {
    console.error(`Could not parse \`bd list --json\` output from target repo.`);
    return null;
  }
  // titles: reconcile handle (create only missing). byTitle: title→id, used to
  // resolve dependency edges into `bd dep add` after issues persist (cp-9f2.3).
  const titles = new Set();
  const byTitle = new Map();
  for (const issue of Array.isArray(parsed) ? parsed : []) {
    if (issue && typeof issue.title === 'string') {
      const t = issue.title.trim();
      titles.add(t);
      if (issue.id && !byTitle.has(t)) byTitle.set(t, issue.id);
    }
  }
  return { titles, byTitle };
}

// cp-9f2.3: add dependency edges via `bd dep add <issue> <depends-on>` once both
// endpoints persist. Idempotent — an edge that already exists is counted as
// skipped, not failed; an endpoint not yet persisted (partial seed) is deferred
// to the next re-run.
function addDependencyEdges(edges, byTitle, repoDir) {
  // `bd dep add` is idempotent (verified: a duplicate add succeeds and does not
  // create a second edge), so we report ensure-semantics, not "newly added".
  let ensured = 0, deferred = 0, failed = 0;
  for (const e of edges) {
    const fromId = byTitle.get(e.fromTitle.trim());
    const toId = byTitle.get(e.toTitle.trim());
    if (!fromId || !toId) { deferred++; continue; }   // endpoint not persisted yet (partial seed)
    try {
      execSync(`bd dep add ${fromId} ${toId}`, {
        cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
      ensured++;
    } catch (err) {
      const msg = (err.stderr?.toString() || err.message || '').toLowerCase();
      if (/already|exist|duplicate/.test(msg)) { ensured++; }   // present (some bd builds error on dup)
      else { failed++; console.log(`    ✗ dep ${fromId} -> ${toId}: ${(err.stderr?.toString() || err.message).split('\n')[0]}`); }   // e.g. a cycle
    }
  }
  return { ensured, deferred, failed };
}

const prdPath = resolvePrd(target);
if (!prdPath) { console.error(`PRD not found: ${target}`); process.exit(1); }

const content = fs.readFileSync(prdPath, 'utf-8');
const { fm, body: hubBody } = parseFrontmatter(content);
if (!fm) { console.error(`No frontmatter in ${prdPath}`); process.exit(1); }

// cp-s4uw: for a folder PRD, criteria may have been split out of the hub into a
// section file. Parse across the hub AND its sections, or a split PRD seeds zero
// issues and reads as "nothing to build" rather than "looked in the wrong file".
// Frontmatter still comes from the hub alone — sections carry no PRD metadata.
const sectionFiles = PRDP.sectionFilesFor(prdPath, PRD_DIR);
const body = sectionFiles.length
  ? hubBody + '\n' + sectionFiles.map((f) => {
      try { return `\n<!-- section: ${path.basename(f, '.md')} -->\n` + fs.readFileSync(f, 'utf-8'); }
      catch (e) { console.error(`  ! unreadable section ${path.basename(f)}: ${e.message}`); return ''; }
    }).join('\n')
  : hubBody;
// Note: no hard-abort on `seeded: true`. Seeding is idempotent and reconciles
// against the target repo's actual beads state below — a fully-seeded PRD
// re-run is a clean no-op; a partial one creates only the missing gap.
if (!fm.folder) { console.error(`PRD has no folder field — cannot determine target repo`); process.exit(1); }

// No issue is created from a PRD the owner has not approved as it stands.
const approval = APPROVAL.approvalState(fm, PRDP.prdFullText(prdPath, PRD_DIR));
if (!approval.ok && !dryRun) {
  console.error(approval.reason === 'not-approved'
    ? `Not seeded: the owner has not approved this PRD.`
    : `Not seeded: the PRD changed after it was approved on ${fm.approved_at}.`);
  console.error(`Ask the owner to read it, then run prd-approve.mjs "${path.basename(prdPath, '.md')}".`);
  process.exit(1);
}
if (!approval.ok) console.log(`[dry-run] Not approved yet (${approval.reason}): a real seed would refuse.`);

const repoDir = projectRepoPath(fm.folder);
if (!fs.existsSync(repoDir)) {
  console.error(`Target repo not found: ${repoDir}`);
  if (!isProjectsDirConfigured()) {
    console.error(`If your repos are not under ~/code, set BRAYNEE_PROJECTS_DIR to your projects root (e.g. export BRAYNEE_PROJECTS_DIR=/path/to/repos).`);
  } else {
    console.error(`(projects root resolved from BRAYNEE_PROJECTS_DIR/BEADS_CODE_DIR: ${CODE_DIR})`);
  }
  process.exit(1);
}
if (!fs.existsSync(path.join(repoDir, '.beads'))) {
  console.error(`Target repo has no .beads dir: ${repoDir}`);
  console.error(`Run \`bd init --shared-server --external -p "${fm.folder}"\` there first, or open a session in that folder so braynee auto-inits beads.`);
  process.exit(1);
}

const items = CORE.parseAcceptanceCriteria(body);
if (items.length === 0) {
  console.error(`No seedable items found in ## Acceptance Criteria section.`);
  console.error(`Expected lines like: - [ ] **[P0] Title** — description`);
  process.exit(1);
}

// cp-9f2.4: append the standard Quality & Deploy (DoD) milestone so the
// definition-of-done becomes beads on every project, sourced from the global
// shipping rule. Skipped via --no-dod, `dod: false` in PRD frontmatter, if
// the rule file is absent, or if the PRD already authored that milestone.
const rulesDir = path.join(os.homedir(), '.claude', 'rules');
const shipPipelinePath = CORE.findShippingRule(rulesDir);
if (noDod || fm.dod === false) {
  console.log('DoD milestone: skipped (--no-dod or `dod: false`).');
} else {
  const dodItems = CORE.buildDodItems({ shipPipelinePath });
  if (dodItems.length === 0) {
    console.log(`DoD milestone: skipped — no shipping rule in ${rulesDir} (looked for ${CORE.SHIPPING_RULE_NAMES.join(', ')}).`);
  } else if (items.some(i => CORE.sameMilestone(i.milestone, CORE.DOD_MILESTONE))) {
    console.log(`DoD milestone: PRD already defines "${CORE.DOD_MILESTONE}" — not injecting.`);
  } else {
    items.push(...dodItems);
    console.log(`DoD milestone: +${dodItems.length} standard "${CORE.DOD_MILESTONE}" issues injected.`);
  }
}

// cp-9f2.3: derive dependency edges (per-line `{after:}` annotations + gated
// milestones) so `bd ready` enforces order: scaffold → build → test → deploy.
const depEdges = CORE.computeDependencyEdges(items);

console.log(`PRD: ${prdPath}`);
console.log(`Target repo: ${repoDir}`);
console.log(`${items.length} acceptance criteria found` +
  `${depEdges.length ? `, ${depEdges.length} dependency edge(s) planned` : ''}.\n`);

const prdLabel = `prd:${path.basename(prdPath, '.md')}`;

// Seeded issues are stubs: the PRD line as title, description and acceptance,
// no Design, no build order. They cannot be claimed until authored (the claim
// gate refuses them), so the seed is not finished until enrichment runs. Said
// explicitly on stdout so an agent reading the output does not stop here.
function nextStepLine(prdName, repo) {
  return `\nNEXT STEP (required): dispatch the braynee:beads-enricher agent for PRD "${prdName}" ` +
    `in ${repo}. It writes Design + Acceptance for each seeded stub and wires the build order; ` +
    `until it runs, braynee's claim gate refuses to start these issues.`;
}

// Steps poured from the `project` recipe for this PRD. Issues go under them, so
// the recipe's approvals hold the issues too. No recipe poured: no parent.
function flowSteps() {
  const out = {};
  let rows = [];
  try {
    rows = require(path.join(import.meta.dirname, '..', 'hooks', 'lib', 'bd-json.js')).parse(execSync('bd list -n 0 --json', { cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }).trim() || '[]') || [];
  } catch { return out; }
  for (const r of rows) {
    const l = r.labels || [];
    if (!l.includes(`flow-prd:${path.basename(prdPath, '.md')}`)) continue;
    for (const f of ['flow:first', 'flow:rest']) if (l.includes(f)) out[f] = r.id;
  }
  return out;
}
const steps = flowSteps();
const epics = new Map();
if (steps['flow:first'] && steps['flow:rest']) console.log(`Project recipe found: first feature under ${steps['flow:first']}, the rest under ${steps['flow:rest']}.\n`);

function buildCreateCmd(item) {
  const labels = [];
  if (item.milestone) labels.push(`milestone:${item.milestone.replace(/\s+/g, '_')}`);
  labels.push(prdLabel);
  const labelArgs = labels.map(l => `-l ${JSON.stringify(l)}`).join(' ');
  const descFlag = item.description ? `-d ${JSON.stringify(item.description)}` : '';
  // Always pass --acceptance: under validation.on-create=error a task without
  // one is refused, and the PRD line is the criterion (see seededAcceptance).
  const accFlag = `--acceptance ${JSON.stringify(CORE.seededAcceptance(item))}`;
  const flow = CORE.flowFor(item, items);
  const parent = (flow === 'flow:rest' && epics.get(item.milestone)) || steps[flow];
  const parentFlag = parent ? `--parent ${parent} --no-inherit-labels` : '';
  return `bd create ${JSON.stringify(item.title)} -p ${PRIORITY_FLAG[item.priority]} ${descFlag} ${accFlag} ${labelArgs} ${parentFlag} --spec-id ${JSON.stringify(`PRD: ${path.basename(prdPath, '.md')}`)}`.trim();
}

if (dryRun) {
  for (const item of items) console.log(`[dry-run] ${buildCreateCmd(item)}`);
  if (depEdges.length) {
    console.log(`\n[dry-run] Planned dependencies (bd dep add <issue> <depends-on>):`);
    for (const e of depEdges) console.log(`[dry-run]   "${e.fromTitle}" depends-on "${e.toTitle}"  (${e.reason})`);
  }
  console.log(`\nDone. ${items.length}/${items.length} issues would be created` +
    `${depEdges.length ? `, ${depEdges.length} dep edge(s) would be added` : ''}.`);
  process.exit(0);
}

// --- Reconcile: only create acceptance criteria not already persisted ---
const before = persistedIssues(prdLabel, repoDir);
if (before === null) {
  console.error(`\nAborting: could not verify existing seeded issues in target repo.`);
  process.exit(1);
}

const missing = items.filter(it => !before.titles.has(it.title.trim()));
const alreadyPresent = items.length - missing.length;
if (alreadyPresent > 0) {
  console.log(`${alreadyPresent}/${items.length} acceptance criteria already present in target — reconciling, creating only the ${missing.length} missing.\n`);
}

// One epic per later milestone with several issues, under the recipe's `rest` step, reused on a re-run.
// The first milestone needs none: the `first` step is its epic.
if (steps['flow:rest']) {
  const slug = path.basename(prdPath, '.md');
  const existing = require(path.join(import.meta.dirname, '..', 'hooks', 'lib', 'bd-json.js'))
    .parse(execSync(`bd list -l ${JSON.stringify(`flow-prd:${slug}`)} -t epic --all -n 0 --json`, { cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }).trim() || '[]') || [];
  for (const ms of CORE.epicMilestones(items)) {
    if (!missing.some((i) => i.milestone === ms)) continue;
    const title = `${ms}: ${slug}`;
    const found = existing.find((e) => e.title === title);
    if (found) { epics.set(ms, found.id); continue; }
    const meta = '--metadata "{\\"execution_agent_type\\":\\"worker\\",\\"execution_suggested_model\\":\\"opus\\",\\"execution_reasoning_effort\\":\\"high\\",\\"execution_mode\\":\\"local\\"}"';
    const out = execSync(`bd create ${JSON.stringify(title)} -t epic -d ${JSON.stringify(`The "${ms}" milestone of the PRD ${slug}.`)} --acceptance ${JSON.stringify('Every issue under this epic is closed with evidence.')} -l ${JSON.stringify(`flow-prd:${slug}`)} -l needs-review --parent ${steps['flow:rest']} --no-inherit-labels ${meta} --json`, { cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const made = JSON.parse(out);
    epics.set(ms, (Array.isArray(made) ? made[0] : made).id);
    console.log(`✓ epic ${title}`);
  }
}

for (const item of missing) {
  const cmd = buildCreateCmd(item);
  try {
    const out = execSync(cmd, { cwd: repoDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }).trim();
    console.log(`✓ ${item.priority} ${item.title}`);
    if (out) console.log(`    ${out.split('\n')[0]}`);
  } catch (err) {
    console.log(`✗ ${item.priority} ${item.title}`);
    console.log(`    ${(err.stderr?.toString() || err.message).split('\n')[0]}`);
  }
}

// --- Verify persistence: re-query the target repo, never trust exit codes ---
const after = persistedIssues(prdLabel, repoDir);
if (after === null) {
  console.error(`\nAborting: created issues but could not re-verify persistence in target repo. Leaving PRD seeded: false so it stays re-runnable.`);
  process.exit(1);
}
const verifiedCount = items.filter(it => after.titles.has(it.title.trim())).length;

// cp-9f2.3: issues now persisted with ids — add the planned dependency edges.
if (depEdges.length) {
  const dep = addDependencyEdges(depEdges, after.byTitle, repoDir);
  console.log(`Dependencies: ${dep.ensured} ensured, ${dep.deferred} deferred (endpoint pending), ${dep.failed} failed.`);
}

if (verifiedCount === items.length) {
  const updated = updateFrontmatter(content, {
    seeded: true,
    seeded_at: new Date().toISOString(),
    seeded_count: verifiedCount,
    updated: new Date().toISOString().slice(0, 10),
  });
  fs.writeFileSync(prdPath, updated, 'utf-8');
  console.log(`\nUpdated PRD: seeded: true, seeded_count: ${verifiedCount} (verified persisted in ${repoDir}).`);
  console.log(`\nDone. ${verifiedCount}/${items.length} issues verified persisted.`);
  console.log(nextStepLine(path.basename(prdPath, '.md'), repoDir));
  process.exit(0);
}

console.error(`\n⚠ Partial seed: only ${verifiedCount}/${items.length} acceptance criteria verified persisted in the target repo.`);
console.error(`  PRD left seeded: false so this command can be re-run safely — it will create only the ${items.length - verifiedCount} still-missing issue(s), no duplicates.`);
process.exit(1);
