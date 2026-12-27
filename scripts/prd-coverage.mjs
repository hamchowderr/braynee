#!/usr/bin/env node
// prd-coverage.mjs — does every PRD acceptance criterion have a workable issue?
// Usage: node prd-coverage.mjs "<Name>"     (exit 0 = complete, 1 = gaps)
//
// Read-only. Reports: criteria with no issue, issues still carrying the seeded
// stub or missing Design, and issues labelled for this PRD that match no
// criterion (scope that never went through the PRD).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getProjectsDir } = require('./lib/projects-root.js');
const { getVaultRoot } = require('./lib/vault-root.js');
const CORE = require('./lib/prd-seed-core.js');
const PRDP = require('./lib/prd-paths.js');
const { stripFrontmatter } = require('./lib/prd-approval.js');

const target = process.argv[2];
if (!target) { console.error('Usage: prd-coverage.mjs "<Name>"'); process.exit(1); }
const PRD_DIR = path.join(getVaultRoot(), '2. Areas', 'Product Manager', 'PRDs');
const hub = PRDP.resolvePrdHub(target, PRD_DIR);
if (!hub) { console.error(`PRD not found: ${target}`); process.exit(1); }
const folder = (fs.readFileSync(hub, 'utf8').match(/^folder:\s*(.+?)\s*$/m) || [])[1];
const name = path.basename(hub, '.md');
const criteria = CORE.parseAcceptanceCriteria(stripFrontmatter(PRDP.prdFullText(hub, PRD_DIR)));

const issues = JSON.parse(execFileSync('bd', ['list', '-l', `prd:${name}`, '--all', '-n', '0', '--json'],
  { cwd: path.join(getProjectsDir(), CORE.parseFrontmatterValue(folder)), encoding: 'utf8', windowsHide: true }) || '[]') || [];

const { missing, stubs, extra } = CORE.coverage(criteria, issues);
console.log(`${name}: ${criteria.length} criteria, ${issues.length} issues`);
for (const t of missing) console.log(`  NO ISSUE      ${t}`);
for (const i of stubs) console.log(`  NOT WRITTEN   ${i.id} ${i.title}`);
for (const i of extra) console.log(`  NOT IN PRD    ${i.id} ${i.title}`);
if (!missing.length && !stubs.length && !extra.length) { console.log('  Complete: every criterion has a written issue.'); process.exit(0); }
process.exit(1);
