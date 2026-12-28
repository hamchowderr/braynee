#!/usr/bin/env node
'use strict';

// claim-hold.test.js — a claimed issue is refused everywhere else, with a real bd.

const assert = require('assert');
const { haveBd, makeLab } = require('./claim-lab.js');

if (!haveBd()) { console.log('bd not installed: skipped'); process.exit(0); }
const lab = makeLab(['one']);
const { a, b, pre, claim, post } = lab;
let code = 0;
try {
  const [one] = lab.ids;
  // Copy a claims; copy b, which has not pulled, is refused.
  let r = pre(a, 's1', one); assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(r.stdout, '');
  r = post(a, 's1', one, claim(a, one)); assert.strictEqual(r.stdout, '', r.stdout);
  r = pre(b, 's2', one); assert.strictEqual(r.status, 2); assert.match(r.stderr, /already being worked on/);

  // In the same copy another thread is refused too; the holder is not.
  assert.strictEqual(pre(a, 's3', one).status, 2);
  assert.strictEqual(pre(a, 's1', one).status, 0);
  console.log('claim-hold: passed');
} catch (e) { code = 1; console.log(`not ok - ${e.message}`); } finally { lab.done(); }
process.exit(code);
