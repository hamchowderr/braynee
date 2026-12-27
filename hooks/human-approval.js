// human-approval.js
// Hook: PreToolUse (Bash|PowerShell) — the owner's approvals are asked of the
// owner, through payload.ask, when a command would
//   - approve a PRD            prd-approve.mjs "<Name>"  (not --check)
//   - open a human gate        bd gate resolve <id>, or bd close <id> on one
//
// Claude Code shows its own permission prompt, in auto mode too; a run where
// nobody can answer (claude -p) is denied, and so is any host that cannot ask. Gates that wait on CI, a PR or a
// timer are not touched.

'use strict';

const path = require('path');
const { execFileSync } = require('child_process');
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const payload = require(path.join(__dirname, 'lib', 'hook-payload.js'));
const bdJson = require(path.join(__dirname, 'lib', 'bd-json.js'));
const { splitSegments, tokenize, baseCmd, stripHeredocBodies } = require(path.join(__dirname, 'lib', 'shell-parse.js'));
const { toNativePath } = require(path.join(__dirname, 'lib', 'git-command.js'));
const { isOpenHumanGate, gatedStep } = require(path.join(__dirname, '..', 'scripts', 'lib', 'human-gates.js'));

const HOOK = 'human-approval';
const ID_RE = /^[a-z][a-z0-9_]*(?:-[a-z0-9_]+)+(?:\.[a-z0-9]+)*$/i;

const BOOL_GLOBALS = new Set(['--json', '-q', '--quiet', '-v', '--verbose', '--readonly', '--sandbox', '--no-color', '--global', '--ignore-schema-skew', '--cpu-profile']);

// Pure: [{ kind: 'prd', name } | { kind: 'gate', explicit, ids, dir }]
function parseApprovals(command, cwd) {
  const out = [];
  if (!command || !/prd-approve|\bbd(?:\.exe)?\b/i.test(command)) return out;
  const parts = splitSegments(stripHeredocBodies(command));
  let dir = null;
  for (let s = 0; s < parts.length; s += 2) {
    const toks = tokenize(String(parts[s]).trim());
    let i = 0;
    while (i < toks.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i])) i++;
    const argv = toks.slice(i);
    if (!argv.length) continue;
    const exe = baseCmd(argv[0]).toLowerCase();
    if (['cd', 'set-location', 'pushd', 'sl'].includes(exe) && argv[1]) {
      dir = path.resolve(dir || cwd || process.cwd(), toNativePath(argv[argv.length - 1]));
      continue;
    }
    const at = argv.findIndex((t) => /(^|[\\/])prd-approve\.mjs$/.test(t));
    if (at !== -1 && !argv.includes('--check')) {
      out.push({ kind: 'prd', name: argv.slice(at + 1).find((t) => !t.startsWith('-')) || '' });
      continue;
    }
    if (exe !== 'bd' && exe !== 'bd.exe') continue;
    let segDir = dir;
    const words = [];
    for (let k = 1; k < argv.length; k++) {
      if (argv[k] === '-C' || argv[k] === '--directory') { segDir = path.resolve(dir || cwd || process.cwd(), toNativePath(argv[++k] || '.')); continue; }
      words.push(argv[k]);
    }
    // Global flags may come first (`bd --actor x gate resolve`): a flag that takes
    // a value must not hide the subcommand behind it.
    const plain = [];
    for (let k = 0; k < words.length; k++) {
      if (!words[k].startsWith('-')) plain.push(words[k]);
      else if (!plain.length && !words[k].includes('=') && !BOOL_GLOBALS.has(words[k])) k++;
    }
    const resolve = plain[0] === 'gate' && plain[1] === 'resolve';
    if (!resolve && plain[0] !== 'close' && plain[0] !== 'done') continue;
    out.push({ kind: 'gate', explicit: resolve, ids: words.filter((t) => ID_RE.test(t)), dir: segDir });
  }
  return out;
}

// Pure: the line the owner reads. null = nothing to ask.
function reasonFor(approval, issues) {
  if (approval.kind === 'prd') return `Approve the PRD "${approval.name}"? Say yes only if you have read it. Issues can be created from it after this.`;
  const rows = Array.isArray(issues) ? issues : [];
  const gates = rows.filter((i) => approval.ids.includes(i.id) && isOpenHumanGate(i));
  if (!gates.length) return approval.explicit && !rows.length ? `Open the approval gate ${approval.ids.join(', ')}?` : null;
  return gates.map((g) => {
    const step = gatedStep(g.id, rows);
    return step ? `Let work start on "${step.title}"?` : `Open the approval gate ${g.id}?`;
  }).join(' ');
}

module.exports = { parseApprovals, reasonFor };

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { input += c; });
  process.stdin.on('end', () => {
    try {
      const p = payload.parse(input);
      const cwd = p.cwd;
      const reasons = [];
      for (const a of parseApprovals(String(p.toolInput.command || ''), cwd)) {
        let issues = [];
        if (a.kind === 'gate') {
          if (!a.ids.length) continue;
          try {
            issues = bdJson.parse(execFileSync('bd', ['list', '--all', '--include-gates', '-n', '0', '--json'],
              { cwd: a.dir || cwd, encoding: 'utf8', timeout: 7000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trim() || '[]');
          } catch (e) { log.warn(HOOK, `bd list failed: ${e.message.split('\n')[0]}`); }
        }
        const r = reasonFor(a, issues);
        if (r) reasons.push(r);
      }
      if (reasons.length) { payload.ask(reasons.join(' ')); return; }
    } catch (e) { log.error(HOOK, `crash: ${e.message}`); }
    process.exit(0);
  });
}
