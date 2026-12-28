'use strict';

// claim-sync.js — keep two threads from working on the same beads issue.
//
// bd's --claim is atomic inside ONE database and between DIFFERENT actors.
// Neither holds here (checked on bd 1.4.2):
//   • every Claude thread is signed `claude` (bd-actor.js), and bd treats a
//     second claim by the same actor as a harmless repeat;
//   • each cloud thread has its own copy of the database, so it cannot see a
//     claim made elsewhere until both sides sync with the Dolt remote.
//
// So the claim gate gets the latest issues first and refuses an issue another thread holds, and
// beads-claim-sync.js stamps the claim with this thread's token, publishes it,
// and reports when another thread's claim got there first.
//
// The token is a one-way hash of the session id: beads databases may be public,
// so the id itself is never written.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const bdJson = require(path.join(__dirname, 'bd-json.js'));
const { overCap } = require(path.join(__dirname, 'dolt-guard.js'));

const TOKEN_KEY = 'claim_token';
// Both hooks hold up the turn, so each fits in a 15 s hooks.json timeout: one
// budget per run, spent down by every bd call. Measured against DoltHub
// (2026-12-27, bd 1.4.2): pull 2-3 s, push 2.5 s, show 0.7 s.
const BUDGET_MS = 13_000;
// What the gate saw is only evidence about a claim made right after it. The time
// the claiming command itself took is added, since it may go on to run a build.
const FRESH_MS = 5 * 60_000;

// The leading letter matters: bd stores an all-digit metadata value as a number,
// so a hash such as 012345678901 would come back changed.
const hash = (s) => `t${crypto.createHash('sha256').update(`braynee-claim:${s}`).digest('hex').slice(0, 12)}`;

/** { own, accepted }: the token this thread writes, and the ones it may re-claim.
 *  A subagent may take over what its main thread claimed. Null without a session id. */
function tokensFor(raw) {
  const session = raw && (raw.session_id || raw.run_id);
  if (!session) return null;
  const main = hash(session);
  const own = raw.agent_id ? hash(`${session}/${raw.agent_id}`) : main;
  return { own, accepted: [...new Set([own, main])] };
}

const tokenOf = (issue) => String((issue && issue.metadata && issue.metadata[TOKEN_KEY]) || '');

/** Issues already being worked on by a thread other than this one. */
function heldByOthers(issues, tokens) {
  if (!tokens) return [];
  return (Array.isArray(issues) ? issues : [])
    .filter((i) => i && i.id && i.status === 'in_progress' && !tokens.accepted.includes(tokenOf(i)));
}

/** Did this thread end up with the claim? `before` is the token seen before claiming. */
function lostTo(issue, tokens, before = '') {
  if (!issue) return false;
  if (issue.status !== 'in_progress') return true;
  const t = tokenOf(issue);
  return !!t && t !== before && !tokens.accepted.includes(t);
}

function heldMessage(held) {
  return ['BLOCKED by braynee claim gate: this issue is already being worked on.', '',
    ...held.map((i) => `${i.id} "${i.title || ''}" was claimed by ${i.assignee || 'someone'}${i.started_at ? ` at ${i.started_at}` : ''}, not by this thread.`), '',
    'Pick another issue from `bd ready`.',
    'Only if the user asked this thread to continue that work, or the other thread is known to have ended: ' +
      `\`bd unclaim ${held[0].id} --force\`, then claim it.`].join('\n');
}

function lostMessage(ids) {
  return `STOP: another thread claimed ${ids.join(', ')} first, so this thread does not hold it. ` +
    'Do not work on it or change it. Pick another issue from `bd ready`.';
}

// ── bd ───────────────────────────────────────────────────────────────────────

// code: bd's exit code, or null when it was not run or was cut off.
function bd(args, cwd, budget, cap = 8_000) {
  const timeout = budget.allow(cap);
  if (timeout === null || overCap()) return { code: null, out: '' };
  try {
    const out = execSync(`bd ${args}`, { cwd, timeout, encoding: 'utf8', windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BD_NON_INTERACTIVE: '1' } });
    return { code: 0, out: String(out || '') };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : null, out: `${e.stdout || ''}${e.stderr || ''}` };
  }
}

function hasRemote(cwd, budget) {
  const r = bd('dolt remote list', cwd, budget, 4_000);
  return r.code === 0 && /^\S+\s+\S+:\/\//m.test(r.out);
}

/** The issues, or null when bd could not say. */
function show(ids, cwd, budget) {
  const r = bd(`show ${ids.join(' ')} --json`, cwd, budget, 4_000);
  if (r.code !== 0) return null;
  try { const j = bdJson.parse(r.out); return Array.isArray(j) ? j : [j]; } catch { return null; }
}

/** Get the latest issues: 'none' (no remote), 'ok' or 'failed'. */
function pull(cwd, budget) {
  if (!hasRemote(cwd, budget)) return 'none';
  return bd('dolt pull', cwd, budget).code === 0 ? 'ok' : 'failed';
}

// ── What the gate saw, handed to the hook that runs after the claim ──────────

const noteFile = (tokens) => path.join(os.tmpdir(), `braynee-claim-${tokens.own}.json`);

function saveNote(tokens, note) {
  try { fs.writeFileSync(noteFile(tokens), JSON.stringify({ ...note, at: Date.now() })); return true; } catch { return false; }
}

function takeNote(tokens, commandMs = 0) {
  try {
    const n = JSON.parse(fs.readFileSync(noteFile(tokens), 'utf8'));
    fs.unlinkSync(noteFile(tokens));
    return Date.now() - n.at < FRESH_MS + (Number(commandMs) || 0) ? n : {};
  } catch { return {}; }
}

module.exports = { TOKEN_KEY, BUDGET_MS, tokensFor, tokenOf, heldByOthers, lostTo, heldMessage, lostMessage, bd, hasRemote, show, pull, saveNote, takeNote };
