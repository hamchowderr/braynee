// beads-close-gate.js
// Hook: PreToolUse (Bash) — verify-before-close gate (cp-9f2.5).
//
// Per ~/.claude/rules/testing.md ("verify behavior, not just logic"), a
// code/build issue should not be closed on logic-green alone. This intercepts
// `bd close <id...>` (and `bd update <id> --status closed`) and checks each
// target issue for a recorded VERIFY step — evidence in the issue NOTES, or
// in the close `--reason`. (Deliberately NOT acceptance_criteria
// or description: those state the PLAN — "verified via X" — so scanning them
// would false-allow every issue.)
//
// Missing evidence BLOCKS the close (exit 2) by default (cp-4u65): as a warning it
// was ignored on most closes. BRAYNEE_CLOSE_GATE=warn only flags it through
// additionalContext, =off disables the gate. Only gates feature/task/bug issues;
// --force bypasses.
//
// Evidence is a `VERIFY: <what ran + what happened>` line, not a word list: words
// cannot tell "verified" from "not verified". Work that was dropped or is a
// duplicate has nothing to test, so `NO CHANGE: <why>` is accepted instead.
//
// Proof (always blocks): an issue whose acceptance names link_before / link_after
// cannot be closed until its metadata holds both, set by scripts/proof.mjs.
// --force does not skip this; BRAYNEE_CLOSE_GATE=off does.
//
// Self-gates in JS (never the hooks.json `if` field — version-unreliable): it
// exits 0 immediately unless the command is a bd close/close-update in a beads
// repo, before any side effect.

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const bdJsonLib = require(path.join(__dirname, 'lib', 'bd-json.js'));
const log = require(path.join(__dirname, 'lib', 'hook-logger.js'));
const { splitSegments, tokenize, stripHeredocBodies } = require(path.join(__dirname, 'lib', 'shell-parse.js'));
const { toNativePath } = require(path.join(__dirname, 'lib', 'git-command.js'));
const { makeBudget } = require(path.join(__dirname, 'lib', 'time-budget.js'));

const HOOK = 'beads-close-gate';
const MODE = (process.env.BRAYNEE_CLOSE_GATE || '').toLowerCase(); // '' or 'block', 'warn', 'off'

// A recorded line in the notes or the close reason. Upper case on purpose: it is a
// label someone wrote, never a word inside a sentence.
const EVIDENCE_RE = /\b(?:VERIFY|NO CHANGE):[ \t]*([^\n]*)/g;
const NOT_EVIDENCE_RE = /^(?:not\b|none\b|n\/?a\b|no\b|todo\b|tbd\b|pending\b|skipp?ed\b|untested\b|unverified\b|later\b|<)/i;
const MIN_EVIDENCE = 10; // "VERIFY: ok" says nothing about what ran
// Issue types worth gating (code/build/deploy work). Others (epic/decision/
// chore/event) are exempt — they have no behavior to verify.
const GATED_TYPES = new Set(['feature', 'task', 'bug']);
// bd id shape, allowing internal '.'/'-' segments (cp-9f2.7, cp-wisp-q8r).
const ID_RE = /\b[a-z]{2,}-[a-z0-9]+(?:[.-][a-z0-9]+)*\b/gi;

// The quoted or bare value of a flag, '' when it is absent.
function flagText(cmd, names) {
  const m = cmd.match(new RegExp(`(?:^|\\s)(?:${names})[=\\s]+(?:"((?:\\\\[\\s\\S]|[^"\\\\])*)"|'([^']*)'|(\\S+))`));
  return m ? (m[1] || m[2] || m[3] || '') : '';
}

// Parse a close-style command into { ids, force, reason } or null.
function parseClose(cmd) {
  let idsPart = null;
  const mClose = cmd.match(/^\s*bd\s+(?:close|done)\s+([\s\S]*)$/i);
  const mUpdate = cmd.match(/^\s*bd\s+update\s+([\s\S]*)$/i);
  if (mClose) idsPart = mClose[1];
  else if (mUpdate && /--status[=\s]+closed\b/.test(cmd)) idsPart = mUpdate[1];
  if (idsPart === null) return null;
  // ids are the leading positional tokens, before the first flag.
  const beforeFlags = idsPart.split(/\s+-/)[0];
  const ids = beforeFlags.match(ID_RE) || [];
  const force = /(^|\s)(-f|--force)\b/.test(cmd);
  const reason = flagText(cmd, '--reason|-r');
  return { ids, force, reason };
}

// cp-szoa: `bd close a b c` calls this once PER id, and each call previously
// allowed 15s against the hook's 10s hooks.json budget — so closing two issues
// could already outlive the hook, which Claude Code then killed mid-run, emitting
// no gate message at all. This is a read-only pre-close check and is safe to
// truncate: an id we run out of time for is simply not gated (fail open), which
// is the same outcome as bd being unavailable.
const BUDGET_MS = 7_000;
const budget = makeBudget(BUDGET_MS);

function showIssue(id, cwd) {
  const timeout = budget.allow(15000);
  if (timeout === null) return null;
  try {
    const out = execSync(`bd show ${id} --json`, {
      cwd, encoding: 'utf8', timeout, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    let j = bdJsonLib.parse(out.trim() || 'null');
    if (Array.isArray(j)) j = j[0];
    return j || null;
  } catch { return null; }
}

function isEvidence(text) {
  for (const [, said] of String(text || '').matchAll(EVIDENCE_RE)) {
    const t = said.trim();
    if (t.length >= MIN_EVIDENCE && !NOT_EVIDENCE_RE.test(t)) return true;
  }
  return false;
}

// Does this issue have recorded evidence (notes or the close reason)?
function hasVerifyEvidence(issue, reason) {
  return isEvidence(reason) || isEvidence(issue && issue.notes);
}

// Links the acceptance asks for that are not on the issue. The same link for both
// is no proof of a change.
function missingProof(issue) {
  const wanted = ['link_before', 'link_after'].filter((k) => String((issue && issue.acceptance_criteria) || '').includes(k));
  const md = (issue && issue.metadata) || {};
  const lacking = wanted.filter((k) => !String(md[k] || '').trim());
  if (!lacking.length && wanted.length === 2 && md.link_before === md.link_after) return ['link_after (same as link_before)'];
  return lacking;
}

// Every close in a command, with the folder it runs in: `cd x && bd close y`.
function parseCloses(command, cwd) {
  const out = [];
  let dir = cwd;
  const added = {}; // notes written earlier in this same command, not in bd yet
  const parts = splitSegments(stripHeredocBodies(command));
  for (let s = 0; s < parts.length; s += 2) {
    const seg = String(parts[s]).trim();
    const argv = tokenize(seg);
    if (/^(cd|pushd|set-location|sl)$/i.test(argv[0] || '') && argv[1]) { dir = path.resolve(dir, toNativePath(argv[argv.length - 1])); continue; }
    const noted = /^bd\s+update\s/i.test(seg) ? flagText(seg, '--append-notes|--notes') : '';
    if (noted) for (const id of seg.split(/\s+-/)[0].match(ID_RE) || []) added[id] = `${added[id] || ''}\n${noted}`;
    const c = parseClose(seg);
    if (c && c.ids.length) out.push({ ...c, dir, added });
  }
  return out;
}

function main() {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', c => { input += c; });
  process.stdin.on('end', () => {
  try {
    if (MODE === 'off') process.exit(0);
    const data = JSON.parse(input || '{}');
    const cmd = (data.tool_input?.command || '').trim();
    const cwd = data.cwd || process.cwd();

    // Self-gate: only bd close / close-update, in a beads repo.
    if (!/\bbd\s+(close|done|update)\b/i.test(cmd)) process.exit(0);
    const closes = parseCloses(cmd, cwd).filter((c) => fs.existsSync(path.join(c.dir, '.beads')));
    if (!closes.length) process.exit(0);

    const flagged = [];
    const unproven = [];
    for (const parsed of closes) for (const id of parsed.ids) {
      const issue = showIssue(id, parsed.dir);
      if (!issue) continue;                            // can't read it → don't get in the way
      const lacking = missingProof(issue);
      if (lacking.length) unproven.push(`${id} needs ${lacking.join(' and ')}`);
      if (parsed.force) continue;                      // explicit override of the verify note
      const type = (issue.issue_type || issue.type || '').toLowerCase();
      if (type && !GATED_TYPES.has(type)) continue;    // epic/decision/chore exempt
      if (!hasVerifyEvidence(issue, `${parsed.reason}\n${parsed.added[id] || ''}`)) flagged.push(id);
    }

    if (unproven.length) {
      log.warn(HOOK, `blocked close without before/after: ${unproven.join('; ')}`);
      process.stderr.write(
        `BLOCKED: ${unproven.join('; ')}. Its acceptance asks for a video or picture of the state before and after. ` +
        `Save each with \`node ${path.join(__dirname, '..', 'scripts', 'proof.mjs').replace(/\\/g, '/')} <issue> before|after <file>\`, look at both, then close. ` +
        `If the before was missed, record it from the version before this change.`
      );
      process.exit(2);
    }
    if (flagged.length === 0) process.exit(0);

    const ids = flagged.join(', ');
    const how =
      `Test the result, then record it: \`bd update <id> --append-notes "VERIFY: <what ran and what happened>"\`, ` +
      `or put the same VERIFY: line in --reason. Record only what was really run. ` +
      `If nothing was built (dropped, duplicate), use "NO CHANGE: <why>".`;
    if (MODE !== 'warn') {
      log.warn(HOOK, `blocked close without verify evidence: ${ids}`);
      process.stderr.write(
        `BLOCKED: ${ids} ${flagged.length > 1 ? 'have' : 'has'} no proof of testing. ${how} ` +
        `If it cannot be tested yet, leave it open and say what it is waiting for. --force is for the user to ask for.`
      );
      process.exit(2);
    }

    // PreToolUse exit-0 stdout is ignored — use the additionalContext channel.
    log.info(HOOK, `flagged close without verify evidence: ${ids}`);
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext: `beads close-gate: ${ids} ${flagged.length > 1 ? 'are' : 'is'} being closed with no proof of testing. ${how}`,
      },
    }));
    process.exit(0);
  } catch (e) {
    log.error(HOOK, `crash: ${e.message}`);
    process.exit(0); // never break the tool call
  }
  });
}

if (require.main === module) main();

module.exports = { missingProof, parseCloses, parseClose, hasVerifyEvidence, GATED_TYPES };
