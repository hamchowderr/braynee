'use strict';
const assert = require('node:assert');
const { openHumanGatesFor, gatedStep } = require('./human-gates.js');
const on = (type, id) => ({ type, depends_on_id: id });
const gate = (id, status, await_type = 'human') => ({ id, issue_type: 'gate', await_type, status });
const rows = (s1) => [gate('g1', s1), gate('g2', 'open'), gate('ci', 'open', 'gh:pr'),
  { id: 'first', status: 'open', title: 'First', dependencies: [on('blocks', 'g1'), on('blocks', 'ci')] },
  { id: 'first.1', status: 'open', dependencies: [on('parent-child', 'first')] },
  { id: 'rest', status: 'open', dependencies: [on('blocks', 'first'), on('blocks', 'g2')] },
  { id: 'loop', status: 'open', dependencies: [on('blocks', 'loop')] }];
const ids = (x, r) => openHumanGatesFor(x, r).map((g) => g.id).sort();
assert.deepStrictEqual(ids('first.1', rows('open')), ['g1'], 'a parent gate holds its children');
assert.deepStrictEqual(ids('first.1', rows('closed')), [], 'an open CI gate is not the owner\'s');
assert.deepStrictEqual(ids('rest', rows('open')), ['g1', 'g2']);
assert.deepStrictEqual(ids('loop', rows('open')), []);
assert.deepStrictEqual(ids('nope', null), []);
assert.strictEqual(gatedStep('g1', rows('open')).title, 'First');
console.log('human-gates: ok');
