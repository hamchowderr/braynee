#!/usr/bin/env node
'use strict';

// claim-offline.test.js — an unreachable remote warns and never blocks, with a real bd.

const assert = require('assert');
const fs = require('fs');
const { haveBd, makeLab } = require('./claim-lab.js');

if (!haveBd()) { console.log('bd not installed: skipped'); process.exit(0); }
const lab = makeLab(['two']);
const { b, rem, pre, claim, post } = lab;
let code = 0;
try {
  const [two] = lab.ids;
  // A remote that cannot be reached warns before and after; it never blocks.
  fs.renameSync(rem, `${rem}-gone`);
  const r = pre(b, 's2', two); assert.strictEqual(r.status, 0, r.stderr); assert.match(r.stdout, /could not get the latest/);
  assert.match(post(b, 's2', two, claim(b, two)).stdout, /could not confirm this claim/);
  console.log('claim-offline: passed');
} catch (e) { code = 1; console.log(`not ok - ${e.message}`); } finally { lab.done(); }
process.exit(code);
