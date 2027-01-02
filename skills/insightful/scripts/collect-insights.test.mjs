// collect-insights.test.mjs: counts active time, typed prompts and real sessions only. Runs on a throwaway home.
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..');
const home = mkdtempSync(join(tmpdir(), 'braynee-insightful-'));
const env = { ...process.env, HOME: home, USERPROFILE: home };
const run = (file, ...args) => spawnSync(process.execPath, [join(SKILL, file), ...args], { encoding: 'utf8', env });

try {
  const proj = join(home, '.claude', 'projects', 'demo');
  mkdirSync(proj, { recursive: true });
  const at = (min) => new Date(Date.UTC(2026, 0, 5, 8, min)).toISOString();
  const user = (min, content, extra = {}) => ({ type: 'user', timestamp: at(min), cwd: '/code/demo', entrypoint: 'cli', message: { role: 'user', content }, ...extra });
  const shell = (min, name, command) => ({ type: 'assistant', timestamp: at(min), message: { role: 'assistant', content: [{ type: 'tool_use', name, input: { command } }] } });
  const save = (id, rows) => writeFileSync(join(proj, id + '.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');

  save('real', [
    user(0, 'Fix the login page. ' + 'x'.repeat(900)),
    shell(12, 'Bash', 'git add a && git commit -m "fix"'),
    user(13, [{ type: 'tool_result', content: 'ok' }]),
    // Five hours idle, then another burst.
    user(313, 'Now the signup page'),
    shell(330, 'PowerShell', 'git -C repo commit -m "feat"'),
    shell(331, 'Bash', 'echo "remember to git commit"'),
    user(331, 'skip me', { isMeta: true }),
  ]);
  save('auto', [user(0, 'Summarize this. ' + 'x'.repeat(1200), { entrypoint: 'sdk-cli' }), shell(20, 'Bash', 'git commit -m x')]);

  let r = run('collect-insights.js');
  assert.strictEqual(r.status, 0, r.stderr);
  const d = JSON.parse(readFileSync(join(home, '.claude', 'usage-data', 'insightful-data.json'), 'utf8'));
  assert.strictEqual(d.total_sessions_found, 1, 'automated runs are not sessions');
  assert.strictEqual(d.total_hours, 0.5, 'the five idle hours are left out (13 + 18 minutes)');
  assert.strictEqual(d.estimated_history_hours, 0);
  assert.strictEqual(d.total_git_commits, 2, 'Bash and PowerShell commits count; a mention in echo does not');
  const sessions = Object.values(d.projects).flatMap(p => p.sessions);
  assert.strictEqual(sessions[0].user_message_count, 2, 'tool results and meta entries are not prompts');

  // A dry run calls no model and writes nothing.
  r = run('backfill-facets.mjs', '--dry-run');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/Would write: 1 +Skipped \(automated\/empty\): 1 +Failed: 0/.test(r.stdout), r.stdout);
  assert.ok(!existsSync(join(home, '.claude', 'usage-data', 'facets', 'real.json')));
  assert.ok(!existsSync(join(home, '.claude', 'usage-data', 'facets-backfill-skipped.json')));
  console.log('collect-insights.test.mjs: ok');
} finally {
  rmSync(home, { recursive: true, force: true });
}
