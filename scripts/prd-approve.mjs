#!/usr/bin/env node
// prd-approve.mjs — record that the owner approved a PRD as it stands now.
// Usage: node prd-approve.mjs "<Name>" [--check]
//
// Refuses while the PRD still has placeholders, open questions, no acceptance
// criteria, or no recorded gap review. hooks/human-approval.js makes Claude Code
// ask the owner before this runs, so an agent cannot approve on its own.
// --check reports the same problems and writes nothing (no prompt).

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getVaultRoot } = require('./lib/vault-root.js');
const CORE = require('./lib/prd-seed-core.js');
const PRDP = require('./lib/prd-paths.js');
const APPROVAL = require('./lib/prd-approval.js');
const { findPrdGaps } = require('../hooks/prd-seed-gate.js');

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const target = args.find((a) => !a.startsWith('--'));
if (!target) { console.error('Usage: prd-approve.mjs "<Name>" [--check]'); process.exit(1); }

const PRD_DIR = path.join(getVaultRoot(), '2. Areas', 'Product Manager', 'PRDs');
const hub = PRDP.resolvePrdHub(target, PRD_DIR);
if (!hub) { console.error(`PRD not found: ${target}`); process.exit(1); }

const raw = fs.readFileSync(hub, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const m = raw.match(/^---\n([\s\S]*?)\n---/);
if (!m) { console.error(`No frontmatter in ${hub}`); process.exit(1); }
const fm = {};
for (const line of m[1].split('\n')) {
  const kv = line.match(/^(\w[\w-]*)\s*:\s*(.*)$/);
  if (kv) fm[kv[1]] = CORE.parseFrontmatterValue(kv[2]);
}

const text = PRDP.prdFullText(hub, PRD_DIR);
const { mvpPlaceholders, openQuestions } = findPrdGaps(text);
const criteria = CORE.parseAcceptanceCriteria(APPROVAL.stripFrontmatter(text));
const problems = [];
if (mvpPlaceholders) problems.push(`${mvpPlaceholders} unfilled placeholder(s) in MVP Definition`);
if (openQuestions) problems.push(`${openQuestions} open question(s) not answered`);
if (!criteria.length) problems.push('no acceptance criteria');
if (criteria.some((c) => /^(first|second|third) criterion$/i.test(c.title))) problems.push('template acceptance criteria still in place');
problems.push(...APPROVAL.planningGaps(text));
const icp = APPROVAL.icpProfiles(text);
if (icp.incomplete.length) problems.push(`ICP Test: "${icp.incomplete[0].name}" is missing ${icp.incomplete[0].lacking.join(', ') || 'a name'}`);
else if (!icp.ready.length) problems.push('no customer described under ICP Test');
if (!/^\d{4}-\d{2}-\d{2}/.test(String(fm.gap_review || ''))) problems.push('no gap review recorded (gap_review: YYYY-MM-DD)');

if (problems.length) {
  console.error(`Not ready to approve: ${path.basename(hub, '.md')}`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
const state = APPROVAL.approvalState(fm, text);
if (checkOnly) {
  console.log(state.ok ? `Approved ${fm.approved_at}, unchanged since.` : `Ready for the owner to approve (${state.reason}).`);
  process.exit(0);
}

let body = m[1];
const today = new Date();
const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
for (const [k, v] of Object.entries({ status: 'active', approved_at: stamp, approved_hash: `"${APPROVAL.contentHash(text)}"` })) {
  const re = new RegExp(`^${k}\\s*:.*$`, 'm');
  body = re.test(body) ? body.replace(re, `${k}: ${v}`) : `${body}\n${k}: ${v}`;
}
fs.writeFileSync(hub, `---\n${body}\n---${raw.slice(m[0].length)}`, 'utf8');
console.log(`Approved: ${path.basename(hub, '.md')} (${criteria.length} acceptance criteria). Any change to the text needs a new approval.`);
