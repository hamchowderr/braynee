#!/usr/bin/env node
'use strict';

// claim-race.test.js — both threads pass the check before either claims, with a real bd.

const assert = require('assert');
const { haveBd, makeLab } = require('./claim-lab.js');

if (!haveBd()) { console.log('bd not installed: skipped'); process.exit(0); }
const lab = makeLab(['one']);
const { a, b, sh, pre, claim, post, token } = lab;
let code = 0;
try {
  const [one] = lab.ids;
  assert.strictEqual(pre(a, 's1', one).status, 0); assert.strictEqual(pre(b, 's2', one).status, 0);
  const outA = claim(a, one); const outB = claim(b, one);
  assert.strictEqual(post(a, 's1', one, outA).stdout, '');
  assert.match(post(b, 's2', one, outB).stdout, /STOP: another thread claimed/);
  assert.strictEqual(token(b, one), token(a, one));

  // The loser's copy is not left stuck: it can still publish.
  sh('bd dolt push', b);
  console.log('claim-race: passed');
} catch (e) { code = 1; console.log(`not ok - ${e.message}`); } finally { lab.done(); }
process.exit(code);
