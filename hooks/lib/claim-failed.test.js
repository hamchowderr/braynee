#!/usr/bin/env node
'use strict';

// claim-failed.test.js — `bd update x --claim && npm test` where the tests fail:
// the claim stands and is published; a claim that never happened is left alone.

const assert = require('assert');
const { haveBd, makeLab } = require('./claim-lab.js');

// Claude Code sends a failed command to this event only.
assert.match(JSON.stringify(require('../hooks.json').hooks.PostToolUseFailure || []), /beads-claim-sync\.js/);

if (!haveBd()) { console.log('bd not installed: skipped'); process.exit(0); }
const lab = makeLab(['one']);
const { a, b, pre, claim, postFailed, token } = lab;
let code = 0;
try {
  const [one] = lab.ids;
  // The claim itself was what failed: nothing to report, nothing marked.
  assert.strictEqual(pre(a, 's1', one).status, 0);
  assert.strictEqual(postFailed(a, 's1', one, 'Error: database is locked').stdout, '');
  assert.strictEqual(token(a, one), undefined);

  // It worked and the next part failed: published, so the other copy is refused.
  assert.strictEqual(pre(a, 's1', one).status, 0);
  assert.strictEqual(postFailed(a, 's1', one, claim(a, one)).stdout, '');
  assert.match(token(a, one), /^t/);
  const r = pre(b, 's2', one);
  assert.strictEqual(r.status, 2); assert.match(r.stderr, /already being worked on/);
  console.log('claim-failed: passed');
} catch (e) { code = 1; console.log(`not ok - ${e.message}`); } finally { lab.done(); }
process.exit(code);
