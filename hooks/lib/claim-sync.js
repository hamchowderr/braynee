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
const { execSync, exec } = require('child_process');
const bdJson = require(path.join(__dirname, 'bd-json.js'));
const { overCap } = require(path.join(__dirname, 'dolt-guard.js'));

const TOKEN_KEY = 'claim_token';
// Both hooks hold up the turn, so each fits in a 15 s hooks.json timeout: one
// budget per run, spent down by every bd call. Measured against DoltHub
// (2026-12-27, bd 1.4.2): pull 2-3 s, push 2.5 s, show 0.7 s.
const BUDGET_MS = 13_000;
// Node stops a command whose output passes 1 MB, and an issue list gets there.
const MAX_OUTPUT = 64 * 1024 * 1024;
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

// The Dolt state file of the embedded database `cwd` belongs to, or null: server
// mode, a redirect, a worktree without its own database.
function embeddedStateFile(cwd) {
  if (process.env.BEADS_DIR || process.env.BEADS_DB) return null;
  try {
    for (let dir = path.resolve(cwd || process.cwd()); ; dir = path.dirname(dir)) {
      const beads = path.join(dir, '.beads');
      if (fs.existsSync(path.join(beads, 'metadata.json'))) {
        if (fs.existsSync(path.join(beads, 'redirect'))) return null;
        const meta = JSON.parse(fs.readFileSync(path.join(beads, 'metadata.json'), 'utf8'));
        if (meta.dolt_mode !== 'embedded' || !meta.dolt_database) return null;
        const file = path.join(beads, 'embeddeddolt', meta.dolt_database, '.dolt', 'repo_state.json');
        return fs.existsSync(file) ? file : null;
      }
      if (fs.existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) return null;
    }
  } catch { return null; }
}

// bd starts no Dolt server for an embedded database, so the server cap has nothing
// to guard there, and counting servers costs 0.4 s on Windows.
const mayRun = (cwd) => !!embeddedStateFile(cwd) || !overCap();

// code: bd's exit code, or null when it was not run or was cut off.
function bd(args, cwd, budget, cap = 8_000) {
  const timeout = budget.allow(cap);
  if (timeout === null || !mayRun(cwd)) return { code: null, out: '' };
  try {
    const out = execSync(`bd ${args}`, { cwd, timeout, encoding: 'utf8', windowsHide: true, maxBuffer: MAX_OUTPUT,
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, BD_NON_INTERACTIVE: '1' } });
    return { code: 0, out: String(out || '') };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : null, out: `${e.stdout || ''}${e.stderr || ''}` };
  }
}

// A bd that finds the database taken sleeps before it tries again, longer each
// time, and can sleep on for seconds after the database is free (4.7 s seen with
// three sessions on Windows, 2027-01-02; a call alone takes 1.2 s). A second,
// fresh call gets in first, so a read this slow is asked twice.
const ASK_AGAIN_MS = 2_500;

/** Run a READ without waiting for it, so two can run together: most of a bd call is
 *  the program starting, which overlaps. Same result as bd(). Never for a write:
 *  the command may run twice, unless `again` is false. */
function read(args, cwd, budget, cap = 8_000, again = true) {
  const timeout = budget.allow(cap);
  if (timeout === null || !mayRun(cwd)) return Promise.resolve({ code: null, out: '' });
  return new Promise((resolve) => {
    const children = [];
    const timers = [];
    const finish = (result) => {
      timers.forEach(clearTimeout);
      resolve(result);
      // Not exec's own timeout: that waits for the pipes, which bd still holds
      // when only the shell around it was stopped.
      for (const c of children) { if (c.exitCode === null) c.kill(); c.stdout.destroy(); c.stderr.destroy(); c.unref(); }
    };
    const start = () => {
      const child = exec(`bd ${args}`, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: MAX_OUTPUT,
        env: { ...process.env, BD_NON_INTERACTIVE: '1' } }, (e, stdout, stderr) => {
        finish(e ? { code: typeof e.code === 'number' ? e.code : null, out: `${stdout || ''}${stderr || ''}` } : { code: 0, out: String(stdout || '') });
      });
      child.stdin.on('error', () => {}).end();
      children.push(child);
    };
    start();
    if (again && timeout > ASK_AGAIN_MS) timers.push(setTimeout(start, ASK_AGAIN_MS));
    timers.push(setTimeout(() => finish({ code: null, out: '' }), timeout));
  });
}

// An embedded database's remotes are in that file, and bd lists the same ones
// (checked on bd 1.5.1). Reading it saves a bd call. Null when it can't answer.
function remoteFromFile(cwd) {
  const file = embeddedStateFile(cwd);
  if (!file) return null;
  try {
    const { remotes } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return remotes && typeof remotes === 'object' ? (Object.keys(remotes).length ? 'yes' : 'none') : null;
  } catch { return null; }
}

/** Does this database have somewhere to publish: 'yes', 'none', or 'unknown' when
 *  bd could not say. `known` is what the gate already found out. */
function remoteState(cwd, budget, known) {
  const state = remoteFromFile(cwd) || (known === 'yes' || known === 'none' ? known : null);
  if (state) return state;
  const r = bd('dolt remote list', cwd, budget, 4_000);
  if (r.code !== 0) return 'unknown';
  return /^\S+\s+\S+:\/\//m.test(r.out) ? 'yes' : 'none';
}

/** The issues, or null when bd could not say. */
async function show(ids, cwd, budget) {
  const r = await read(`show ${ids.join(' ')} --json`, cwd, budget, 6_000);
  if (r.code !== 0) return null;
  try { const j = bdJson.parse(r.out); return Array.isArray(j) ? j : [j]; } catch { return null; }
}

/** Get the latest issues from the remote. */
const pull = (cwd, budget) => bd('dolt pull', cwd, budget).code === 0;

/** What to tell a thread whose claim could not be checked. A remote is named only
 *  when there is one. */
function unconfirmedMessage(remote, tokens) {
  if (remote === 'yes') {
    return 'braynee: could not confirm this claim on the Dolt remote, so another thread may hold it too. Before starting work, ' +
      `run \`bd sync\`, then \`bd show <id> --json\`. It is yours only if the sync succeeds and metadata.${TOKEN_KEY} is ${tokens.own}; otherwise pick another issue.`;
  }
  return 'braynee: could not check this claim, so another session may hold it too. Before starting work, run `bd show <id> --json`. ' +
    `It is yours if metadata.${TOKEN_KEY} is ${tokens.own}. If there is no ${TOKEN_KEY}, run \`bd update <id> --set-metadata ${TOKEN_KEY}=${tokens.own}\`. Otherwise pick another issue.`;
}

// ── One session at a time ────────────────────────────────────────────────────

// Reading who holds an issue and writing this session's token are two bd calls.
// Sessions doing both at the same instant each read "nobody" and the last write
// won, so two of three were told they hold it (2027-01-02). The turn is a file per
// issue, in the temp folder: sessions that share a database share a machine, and
// those that don't are sorted out by the push.
const TURN_STALE_MS = 20_000; // longer than a hook may run, so its owner is gone
const turnFile = (id) => path.join(os.tmpdir(), `braynee-claim-turn-${hash(id)}.lock`);

function takeTurn(file, token) {
  try { fs.writeFileSync(file, token, { flag: 'wx' }); return true; } catch { /* someone's turn */ }
  try { if (Date.now() - fs.statSync(file).mtimeMs > TURN_STALE_MS) fs.unlinkSync(file); } catch { /* just ended */ }
  return false;
}

/** Run `fn` while no other session on this machine is settling the same issues.
 *  Returns null, without running it, when the turn did not come in time. */
async function inTurn(ids, tokens, budget, fn) {
  const held = [];
  try {
    for (const file of [...new Set(ids)].sort().map(turnFile)) { // one order, so two sessions never wait on each other
      while (!takeTurn(file, tokens.own)) {
        if (budget.exhausted()) return null;
        await new Promise((r) => setTimeout(r, 50));
      }
      held.push(file);
    }
    return await fn();
  } finally {
    for (const file of held) try { fs.unlinkSync(file); } catch { /* already gone */ }
  }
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

module.exports = { TOKEN_KEY, BUDGET_MS, tokensFor, tokenOf, heldByOthers, lostTo, heldMessage, lostMessage, unconfirmedMessage, bd, read, inTurn, turnFile, remoteFromFile, remoteState, show, pull, saveNote, takeNote };
