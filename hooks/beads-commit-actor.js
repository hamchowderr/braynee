// beads-commit-actor.js
// Hook: SessionStart — give Claude's shell the identity bd's git hook signs
// commits with, so agent commits carry an `Executed-By:` trailer (cp-uif3.5).
//
// bd's prepare-commit-msg hook (`bd hooks run prepare-commit-msg`, installed by
// `bd hooks install`) appends `Executed-By: <actor>` to a commit message, but
// ONLY when the BD_ACTOR environment variable is set. It reads BD_ACTOR and
// nothing else — not BEADS_ACTOR, not `--actor`, not git config. Verified in
// beads source (cmd/bd/hooks.go, runPrepareCommitMsgHook) and live on bd 1.3.4:
// with the hook installed, `BEADS_ACTOR=claude git commit` adds no trailer and
// `BD_ACTOR=claude git commit` does. The issue text said "set BEADS_ACTOR";
// that is the audit-trail variable, and it never reaches the commit.
//
// So this hook appends `export BD_ACTOR=claude` to $CLAUDE_ENV_FILE, which
// Claude Code sources before every Bash command it runs. Chosen over rewriting
// `git commit` into `BD_ACTOR=claude git commit` for the same reason
// bd-actor.js uses `--actor`: an env prefix stops `Bash(git commit *)` allow
// rules from matching. The owner's own terminal never sees the variable, so
// their commits stay unsigned, which is correct.
//
// bd also reads BD_ACTOR as a (deprecated) fallback for its audit-trail actor,
// below BEADS_ACTOR and `--actor`. That resolves to the same `claude` that
// beads-actor-sign.js writes, and a subagent's explicit `--actor
// claude/<type>` still wins.
//
// It also sets BD_EXPORT_INTERVAL=1ms. bd saves .beads/issues.jsonl at most once
// a minute, so a claim made soon after another change stayed out of that file until
// the next change, and sessions that start while bd is slow read the file
// (beads-work-surface.js, cp-aek8.18). With 1ms every change is saved with the
// command that made it. Not 0s: bd 1.5.1 takes that as not set.
//
// Never overrides an actor the user already set (BD_ACTOR or BEADS_ACTOR in the
// environment), and never writes the line twice (SessionStart also fires on
// resume, clear and compact). The same goes for the interval. Claude Code only: other hosts have no env file.
// No output: there is nothing the model needs to read.

'use strict';

const fs = require('fs');
const path = require('path');
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const payload = require(path.join(__dirname, 'lib', 'hook-payload.js'));

const HOOK = 'beads-commit-actor';
const ACTOR = 'claude';
const LINE = `export BD_ACTOR=${ACTOR}`;
const SAVE_LINE = 'export BD_EXPORT_INTERVAL=1ms';

/** What to do for this environment: 'skip:<reason>' or 'write'. Pure, for tests. */
function decide(env, existing) {
  if (!env.CLAUDE_ENV_FILE) return 'skip:no-env-file';
  if (env.BD_ACTOR || env.BEADS_ACTOR) return 'skip:actor-already-set';
  if (/^\s*export\s+BD_ACTOR=/m.test(existing || '')) return 'skip:already-written';
  return 'write';
}

/** The lines to add to the env file. Pure, for tests. */
function linesFor(env, existing) {
  const lines = [];
  if (decide(env, existing) === 'write') lines.push(LINE);
  if (env.CLAUDE_ENV_FILE && !env.BD_EXPORT_INTERVAL && !/^\s*export\s+BD_EXPORT_INTERVAL=/m.test(existing || '')) lines.push(SAVE_LINE);
  return lines;
}

async function main() {
  const p = await payload.read();
  if (p.host !== 'claude-code') return;
  const file = process.env.CLAUDE_ENV_FILE;
  let existing = '';
  try { existing = file ? fs.readFileSync(file, 'utf8') : ''; } catch { existing = ''; }
  const lines = linesFor(process.env, existing);
  if (!lines.length) { log.info(HOOK, decide(process.env, existing)); return; }
  const sep = existing && !existing.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(file, `${sep}${lines.join('\n')}\n`);
  log.info(HOOK, `wrote ${lines.join(', ')}`);
}

if (require.main === module) {
  main().catch((e) => { try { log.warn(HOOK, String(e && e.message || e)); } catch { /* logging the failure failed too; a SessionStart hook must still exit 0 */ } })
    .finally(() => process.exit(0));
}

module.exports = { decide, linesFor, LINE, SAVE_LINE };
