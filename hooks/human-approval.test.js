'use strict';
const assert = require('node:assert');
const { parseApprovals, reasonFor } = require('./human-approval.js');
const p = (c) => parseApprovals(c, process.cwd());
assert.deepStrictEqual(p('node "/a b/prd-approve.mjs" "My App"'), [{ kind: 'prd', name: 'My App' }]);
assert.deepStrictEqual(p('node x/prd-approve.mjs App --check'), []);
assert.deepStrictEqual(p('git status && echo bd close'), []);
assert.strictEqual(p('ls && bd gate resolve a-mol-1')[0].explicit, true);
assert.deepStrictEqual(p('bd close a-mol-1 a-2 --reason ok')[0].ids, ['a-mol-1', 'a-2']);
assert.strictEqual(p('bd --actor claude gate resolve a-mol-1')[0].explicit, true, 'a value flag does not hide the subcommand');
assert.deepStrictEqual(p('bd --json --actor=x close a-mol-1')[0].ids, ['a-mol-1']);
assert.deepStrictEqual(p('bd --actor close list'), []);
const rows = [{ id: 'a-1', issue_type: 'gate', await_type: 'human', status: 'open' }, { id: 'a-2', issue_type: 'gate', await_type: 'gh:pr', status: 'open' },
  { id: 'a-3', title: 'Build', dependencies: [{ type: 'blocks', depends_on_id: 'a-1' }] }];
assert.strictEqual(reasonFor({ kind: 'gate', ids: ['a-1'] }, rows), 'Let work start on "Build"?');
assert.strictEqual(reasonFor({ kind: 'gate', ids: ['a-2', 'a-3'] }, rows), null, 'CI gates and plain issues do not ask');
assert.ok(reasonFor({ kind: 'gate', ids: ['a-1'], explicit: true }, []), 'bd unreadable: an explicit resolve still asks');
const { askPayload } = require('./lib/hook-payload.js');
assert.strictEqual(askPayload('q', 'PreToolUse', { CLAUDE_PROJECT_DIR: '/x' }).exitCode, 0);
for (const env of [{}, { MASTRA_HOOK_EVENT: 'x', CLAUDE_PROJECT_DIR: '/x' }, { PLUGIN_ROOT: '/p', CLAUDE_PROJECT_DIR: '/x' }]) {
  assert.strictEqual(askPayload('q', 'PreToolUse', env).exitCode, 2, 'a host that cannot ask is blocked');
}
console.log('human-approval: ok');
