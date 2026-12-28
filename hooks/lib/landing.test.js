#!/usr/bin/env node
'use strict';

// landing.test.js — what counts as shipping work, and as wrapping an issue up.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { landingState, readSince } = require('./landing.js');

let n = 0;
const run = (command, { fail = false, name = 'Bash' } = {}) => {
  const id = `t${n++}`;
  return [
    JSON.stringify({ message: { content: [{ type: 'tool_use', id, name, input: command ? { command } : {} }] } }),
    JSON.stringify({ message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: fail }] } }),
  ];
};
const state = (...calls) => landingState(calls.flat(), 'lab-1');

test('a push or a new pull request counts as shipped', () => {
  for (const c of ['git push', 'cd app && git push -u origin fix/x', 'git -C "/my app" push', 'gh pr create --fill', 'gh stack submit']) {
    assert.strictEqual(state(run(c)), 'shipped', c);
  }
  assert.strictEqual(state(run('', { name: 'mcp__github__create_pull_request' })), 'shipped');
});

test('other work, failed pushes and mentions of a push do not', () => {
  for (const c of ['git commit -m "git push later"', 'bd dolt push', 'git push --dry-run', 'echo git push', 'gh pr view 3']) {
    assert.strictEqual(state(run(c)), 'none', c);
  }
  assert.strictEqual(state(run('git push', { fail: true })), 'none');
  assert.strictEqual(landingState(['{"message":{"content":"git push"}}', 'not json "tool_use"'], 'lab-1'), 'none');
});

test('closing the issue or leaving a note after shipping is a wrap-up', () => {
  for (const c of ['bd close lab-1 --reason "done"', 'bd update lab-1 --append-notes "PR open\nwaits for review"', 'bd --actor claude update lab-1 --status blocked']) {
    assert.strictEqual(state(run('git push'), run(c)), 'wrapped-up', c);
  }
});

test('a note before shipping, or on another issue, is not', () => {
  assert.strictEqual(state(run('bd update lab-1 --append-notes "started"'), run('git push')), 'shipped');
  assert.strictEqual(state(run('git push'), run('bd close lab-12 --reason "done"')), 'shipped');
  assert.strictEqual(state(run('git push'), run('bd update lab-1 --status in_progress')), 'shipped');
  assert.strictEqual(state(run('git push'), run('bd close lab-1', { fail: true })), 'shipped');
});

test('readSince: only whole lines after the offset', () => {
  const f = path.join(os.tmpdir(), `landing-${process.pid}.jsonl`);
  try {
    fs.writeFileSync(f, 'é1\ntwo\nhal');
    const a = readSince(f, 4);
    assert.deepStrictEqual(a, { lines: ['two', ''], next: 8 });
    fs.appendFileSync(f, 'f\n');
    assert.deepStrictEqual(readSince(f, a.next).lines, ['half', '']);
    assert.deepStrictEqual(readSince(`${f}.gone`, 5), { lines: [], next: 5 });
  } finally { fs.rmSync(f, { force: true }); }
});
