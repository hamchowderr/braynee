// bd-calls.js — the bd commands a finished Bash/PowerShell command ran, and the
// directory each one ran in. For PostToolUse hooks (cp-u84r).
//
// Two facts about a PostToolUse payload, measured on Claude Code 2.1.358
// (Linux, 2027-01-02):
//
//   • `tool_input.command` is the command as rewritten by PreToolUse hooks, and
//     beads-actor-sign turns every `bd …` into `bd --actor claude …`. A pattern
//     such as /^bd\s+close/ therefore never matches what Claude runs.
//   • `cwd` is where the shell is AFTER the command: the target of a `cd` that
//     persisted, but the session's folder when the command cd'd inside `( )` or
//     ended outside the workspace, where Claude Code resets the shell.
//
// So an absolute directory named in the command is used as written. A relative
// one is not resolved, because `cwd` may already include it: `cd .. && bd close`
// would climb twice. It falls back to `cwd`.

'use strict';

const path = require('path');
const { resolveSegments, shellFor } = require(path.join(__dirname, 'git-command.js'));
const { commandsIn, baseCmd } = require(path.join(__dirname, 'shell-parse.js'));

const DIR_FLAG = /^(?:-C|--directory)$/;
const VALUE_FLAG = /^(?:--actor|--db)$/;
const INLINE_FLAG = /^(-C|--directory|--actor|--db)=(.*)$/s;

/** Every segment of `command` as { text, dir }. */
function segmentsRun(command, cwd, toolName) {
  return resolveSegments(String(command || ''), null, { shell: shellFor(toolName) })
    .map((s) => ({
      text: s.text.replace(/^[\s({!&]+/, '').replace(/[\s)}&]+$/, ''),
      dir: s.dir || cwd,
    }));
}

/** Every bd call as { args, dir }, `args` starting at the subcommand. */
function bdCalls(command, cwd, toolName) {
  const calls = [];
  if (!/\bbd\b/i.test(String(command || ''))) return calls;
  for (const seg of segmentsRun(command, cwd, toolName)) {
    for (const argv of commandsIn(seg.text)) {
      if (baseCmd(argv[0]).toLowerCase() !== 'bd') continue;
      const args = [];
      let dir = seg.dir;
      const into = (d) => { if (d) dir = path.resolve(dir || '.', d); };
      for (let i = 1; i < argv.length; i++) {
        const inline = INLINE_FLAG.exec(argv[i]);
        if (DIR_FLAG.test(argv[i])) into(argv[++i]);
        else if (VALUE_FLAG.test(argv[i])) i++;
        else if (inline) { if (DIR_FLAG.test(inline[1])) into(inline[2]); } else args.push(argv[i]);
      }
      calls.push({ args, dir });
    }
  }
  return calls;
}

const ISSUE_ID = /^[A-Za-z][\w-]*-[\w.]+$/;

/** The status change one bd call makes, as { issueId, newStatus }, or null. */
function statusChange(args) {
  const [sub, ...rest] = args;
  const issueId = rest.find((a) => ISSUE_ID.test(a));
  if (!issueId) return null;
  if (sub === 'close') return { issueId, newStatus: 'closed' };
  if (sub !== 'update') return null;
  if (rest.includes('--claim')) return { issueId, newStatus: 'in_progress' };
  const at = rest.findIndex((a) => a === '--status' || a === '-s');
  const inline = rest.map((a) => /^(?:--status|-s)=(.*)$/.exec(a)).find(Boolean);
  const status = at !== -1 ? rest[at + 1] : inline && inline[1];
  return /^(?:in_progress|open|blocked|closed)$/.test(status || '') ? { issueId, newStatus: status } : null;
}

module.exports = { segmentsRun, bdCalls, statusChange };
