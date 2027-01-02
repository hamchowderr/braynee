#!/usr/bin/env node
// convert-execution-metadata.mjs — move one repo's unfinished issues from
// braynee's earlier execution metadata values to the ones the beads docs list.
// Closed issues are history and stay as they are. Prints the changes and writes
// nothing unless --apply is given. An unset key stays unset.
//
//   node scripts/convert-execution-metadata.mjs [repo] [--apply]

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { REQUIRED, check, convert, updateArgs } = require('../hooks/lib/execution-metadata.js');
const { parseList } = require('../hooks/lib/bd-json.js');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const cwd = args.find((a) => !a.startsWith('--')) || process.cwd();
const bd = (...a) => execFileSync('bd', a, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

const issues = parseList(bd('list', '--all', '--include-gates', '-n', '0', '--json')).filter((i) => i.status !== 'closed');
let changed = 0;
let failed = 0;
for (const i of issues) {
  const unknown = REQUIRED.filter((k) => check(k, (i.metadata || {})[k]) === 'unknown');
  if (unknown.length) { failed++; console.log(`? ${i.id}: no translation for ${unknown.map((k) => `${k}=${i.metadata[k]}`).join(', ')}`); }
  const update = updateArgs(convert(i.metadata));
  if (!update) continue;
  console.log(`${apply ? '✓' : '-'} ${i.id}: ${update}`);
  if (apply) {
    bd('update', i.id, ...update.split(' '));
    // Read back: two quick bd writes have been seen to drop one.
    const [now] = parseList(bd('show', i.id, '--json'));
    if (!now || updateArgs(convert(now.metadata))) { failed++; console.log(`✗ ${i.id}: the change did not stick`); continue; }
  }
  changed++;
}
console.log(`${changed} of ${issues.length} unfinished issues ${apply ? 'changed' : 'would change (run again with --apply)'}.`);
process.exit(failed ? 1 : 0);
