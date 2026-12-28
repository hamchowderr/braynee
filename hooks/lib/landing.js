'use strict';

// landing.js — has this thread shipped work on an issue it still holds?
//
// beads-claim-sync.js records each claim with the transcript's size at that
// moment. When a turn ends, beads-stop-check.js reads only what was written
// since, and looks for a push or a new pull request that worked. Without a claim
// on record nothing is read, so ordinary turns cost one missing-file check.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { commandSegments } = require(path.join(__dirname, 'git-command.js'));

const recordFile = (tokens) => path.join(os.tmpdir(), `braynee-landing-${tokens.own}.json`);

/** { <issue id>: { dir, from, state } }, empty when this thread has claimed nothing. */
function claimsOf(tokens) {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(tokens), 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  } catch { return {}; }
}

function saveClaims(tokens, claims) {
  try {
    if (Object.keys(claims).length) fs.writeFileSync(recordFile(tokens), JSON.stringify(claims));
    else fs.rmSync(recordFile(tokens), { force: true });
    return true;
  } catch { return false; }
}

function sizeOf(file) {
  try { return fs.statSync(file).size; } catch { return 0; }
}

// `command` is the one that claimed. It is already in the transcript, before
// `from`, so a push chained after the claim is noted here.
function recordClaims(tokens, ids, dir, transcript, command) {
  if (!transcript || !ids.length) return false; // nothing the end-of-turn check could read
  const claims = claimsOf(tokens);
  const from = sizeOf(transcript);
  for (const id of ids) claims[id] = { dir, from, state: stateAfter(commandSegments(command), id, 'none') };
  return saveClaims(tokens, claims);
}

/** Whole lines written after byte `from`, and the byte the next read starts at. */
function readSince(file, from) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const start = from <= size ? from : 0;
    const buf = Buffer.alloc(size - start);
    const got = fs.readSync(fd, buf, 0, buf.length, start);
    const end = buf.subarray(0, got).lastIndexOf(10) + 1;
    return { lines: buf.subarray(0, end).toString('utf8').split('\n'), next: start + end };
  } catch { return { lines: [], next: from }; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ } }
}

const SHIP = /^(?:git\s+(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)\s+)?push\b(?!.*--dry-run)|gh\s+pr\s+create\b|gh\s+stack\s+submit\b)/i;
const WRAP_UP = /^bd\s.*(?:\b(?:close|unclaim|defer|note|comment|comments)\b|--append-notes|--notes|(?:--status|-s)[= ](?!in_progress))/is;

/** Tool calls that did not fail, in order: { name, segments }. */
function callsIn(lines) {
  const calls = new Map();
  for (const line of lines) {
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
    let content;
    try { content = JSON.parse(line).message.content; } catch { continue; }
    for (const c of Array.isArray(content) ? content : []) {
      if (c.type === 'tool_use') {
        const cmd = c.input && c.input.command;
        calls.set(c.id, { name: String(c.name || ''), segments: typeof cmd === 'string' ? commandSegments(cmd) : [] });
      } else if (c.type === 'tool_result' && c.is_error) calls.delete(c.tool_use_id);
    }
  }
  return [...calls.values()];
}

function stateAfter(segments, id, start) {
  let state = start;
  for (const s of segments) {
    if (SHIP.test(s)) state = 'shipped';
    else if (state === 'shipped' && WRAP_UP.test(s) && s.split(/[\s"'=,]+/).includes(id)) state = 'wrapped-up';
  }
  return state;
}

/** 'none', or 'shipped', or 'wrapped-up' when the issue was noted or closed after shipping. */
function landingState(lines, id, start = 'none') {
  let state = start;
  for (const { name, segments } of callsIn(lines)) {
    if (/create_pull_request$/i.test(name)) state = 'shipped';
    state = stateAfter(segments, id, state);
  }
  return state;
}

function landingMessage(issues) {
  const list = issues.map((i) => `${i.id} "${i.title || ''}"`).join(', ');
  return `braynee: this thread pushed work or opened a pull request and still holds ${list}. ` +
    'An issue is finished when its acceptance criteria are met and its work is merged, or pushed to main in a repo that ships that way: ' +
    '`bd close <id> --reason "<evidence>"`. ' +
    'Otherwise it stays open with a note of what is done, what is left and what it waits for (such as the PR link): `bd update <id> --append-notes "…"`. ' +
    '`bd dolt push` then shares it with other threads. This reminder appears once per claim.';
}

module.exports = { claimsOf, saveClaims, recordClaims, readSince, landingState, landingMessage };
