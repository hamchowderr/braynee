#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { readyWork } = require('./ready-work.js');

const it = (id, status = 'open', deps = [], more = {}) => ({ id, status, priority: 2, issue_type: 'task', created_at: '2027-01-01T00:00:00Z',
  dependencies: deps.map(([type, to]) => ({ type, depends_on_id: to })), ...more });
const ids = (list) => readyWork(list, Date.parse('2027-01-02')).map((i) => i.id).join(' ');

let pass = 0; const fails = [];
const test = (name, got, want) => { try { assert.strictEqual(got, want); pass++; } catch { fails.push(`${name}: got "${got}", want "${want}"`); } };

test('only open issues', ids([it('a'), it('b', 'in_progress'), it('c', 'closed'), it('d', 'blocked'), it('e', 'deferred')]), 'a');
for (const s of ['open', 'in_progress', 'blocked', 'deferred']) {
  test(`behind a ${s} issue`, ids([it('a', s), it('b', 'open', [['blocks', 'a']])]), s === 'open' ? 'a' : '');
}
test('a finished blocker is no blocker', ids([it('a', 'closed'), it('b', 'open', [['blocks', 'a']]), it('c', 'open', [['blocks', 'gone']])]), 'b c');
test('a gate blocks and is not work itself', ids([it('g', 'open', [], { issue_type: 'gate' }), it('b', 'open', [['blocks', 'g']])]), '');
test('a blocked parent blocks its children, at any depth',
  ids([it('x', 'in_progress'), it('p', 'open', [['blocks', 'x']]), it('p.1', 'open', [['parent-child', 'p']]), it('p.1.1', 'open', [['parent-child', 'p.1']])]), '');
test('a free parent does not', ids([it('p'), it('p.1', 'open', [['parent-child', 'p']])]), 'p p.1');
test('related issues do not block', ids([it('a', 'in_progress'), it('b', 'open', [['related', 'a'], ['discovered-from', 'a']])]), 'b');
test('put off until a later day', ids([it('a', 'open', [], { defer_until: '2030-01-01' }), it('b', 'open', [], { defer_until: '2026-01-01' })]), 'b');
test('priority first, then the oldest', ids([it('a', 'open', [], { created_at: '2027-01-01T05:00:00Z' }), it('b'), it('c', 'open', [], { priority: 0 })]), 'c b a');
test('a loop of parents ends', ids([it('a', 'open', [['parent-child', 'b']]), it('b', 'open', [['parent-child', 'a']])]), 'a b');

for (const f of fails) console.log(`not ok - ${f}`);
console.log(`ready-work: ${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
