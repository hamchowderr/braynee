'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { REQUIRED, check, convert, updateArgs } = require('./execution-metadata.js');
const { haveBd, makeLab } = require('./claim-lab.js');

const ROOT = path.join(__dirname, '..', '..');
let passed = 0; let failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}\n  ${e.message}`); }
}

test('docs values pass, others are old, unknown or missing', () => {
  for (const [k, v, want] of [
    ['execution_mode', 'staged', 'ok'], ['execution_mode', 'review', 'old'], ['execution_mode', 'fast', 'unknown'],
    ['execution_mode', 'constructor', 'unknown'], ['execution_mode', '$MODE', 'ok'], ['execution_mode', '', 'missing'],
    ['execution_reasoning_effort', 'xhigh', 'ok'], ['execution_reasoning_effort', 'max', 'unknown'],
    ['execution_agent_type', 'mixed', 'ok'], ['execution_agent_type', 'braynee:autopilot', 'old'],
    ['execution_suggested_model', 'any-model', 'ok'], ['execution_suggested_model', undefined, 'missing'],
  ]) assert.strictEqual(check(k, v), want, `${k}=${v}`);
});

test('the latitude of an old mode becomes a label', () => {
  assert.deepStrictEqual(convert({ execution_agent_type: 'Explore', execution_mode: 'plan' }),
    { set: { execution_agent_type: 'explorer', execution_mode: 'local' }, labels: ['needs-plan'] });
  assert.strictEqual(updateArgs(convert({ execution_mode: 'autonomous' })), '--set-metadata execution_mode=local');
  assert.strictEqual(updateArgs(convert({ execution_mode: 'delegated' })), '');
});

test('every shipped formula and agent file uses docs values only', () => {
  const files = ['formulas', path.join('.beads', 'formulas'), 'agents', path.join('skills', 'setup', 'rules-templates')]
    .map((d) => path.join(ROOT, d)).filter((d) => fs.existsSync(d))
    .flatMap((d) => fs.readdirSync(d).map((f) => path.join(d, f))).filter((f) => /\.(toml|md)$/.test(f));
  let seen = 0;
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/(execution_(?:agent_type|reasoning_effort|mode))"?\s*[=:]\s*"?([\w:.-]+)/g)) {
      seen++;
      assert.strictEqual(check(m[1], m[2]), 'ok', `${path.relative(ROOT, f)}: ${m[0]}`);
    }
  }
  assert.ok(seen > 50, `only ${seen} values found`);
});

if (haveBd()) {
  test('the converter changes unfinished issues on --apply, and only then', () => {
    const lab = makeLab(['one', 'two'], { remote: false });
    try {
      const [one, two] = lab.ids;
      for (const id of lab.ids) lab.sh(`bd --sandbox update ${id} --set-metadata execution_mode=review --set-metadata execution_agent_type=general-purpose`, lab.a);
      lab.sh(`bd --sandbox close ${two}`, lab.a);
      const show = (id) => [].concat(JSON.parse(lab.sh(`bd show ${id} --json`, lab.a)))[0];
      const run = (...a) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'convert-execution-metadata.mjs'), lab.a, ...a], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      assert.ok(run().includes('1 of 1 unfinished issues would change'));
      assert.strictEqual(show(one).metadata.execution_mode, 'review');
      run('--apply');
      const now = show(one);
      for (const k of REQUIRED) assert.strictEqual(check(k, now.metadata[k]), 'ok', k);
      assert.ok(now.labels.includes('needs-review'));
      assert.strictEqual(show(two).metadata.execution_mode, 'review');
      assert.ok(run('--apply').startsWith('0 of 1'));
    } finally { lab.done(); }
  });
} else console.log('bd not installed: converter test skipped');

console.log(`execution-metadata: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
