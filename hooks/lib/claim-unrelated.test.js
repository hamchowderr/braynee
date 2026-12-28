#!/usr/bin/env node
'use strict';

// claim-unrelated.test.js — an unrelated change published mid-claim costs nothing, with a real bd.

const assert = require('assert');
const { haveBd, makeLab } = require('./claim-lab.js');

if (!haveBd()) { console.log('bd not installed: skipped'); process.exit(0); }
const lab = makeLab(['two', 'three']);
const { a, b, sh, pre, claim, post, token } = lab;
let code = 0;
try {
  const [two, three] = lab.ids;
  // Copy a publishes between copy b's check and b's claim.
  assert.strictEqual(pre(b, 's2', two).status, 0);
  sh(`bd --sandbox update ${three} --append-notes other`, a); sh('bd dolt push', a);
  assert.strictEqual(post(b, 's2', two, claim(b, two)).stdout, '');
  sh('bd dolt pull', a);
  assert.strictEqual(token(a, two), token(b, two));
  console.log('claim-unrelated: passed');
} catch (e) { code = 1; console.log(`not ok - ${e.message}`); } finally { lab.done(); }
process.exit(code);
