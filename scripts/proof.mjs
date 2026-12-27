#!/usr/bin/env node
// proof.mjs — put a video or picture of the state before or after a change on GitHub.
// Usage: node proof.mjs <issue> before|after <file.webm|mp4|mov|png|jpg>
//        node proof.mjs --collect
//
// Uploads the file as a GitHub attachment, sets link_before or link_after on the
// issue, and prints the text to put in the PR, where a video shows as a player.
//
// Claude Code cloud sessions and GitHub Actions cannot upload attachments (checked
// 2026-12-27: HTTP 415 and 404). There the file waits on its own branch, and
// --collect, run on a computer signed in to gh, uploads every waiting file, posts it
// on the issue's PR (link_pr) and removes the branch.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const TYPES = { webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const WAITING = 'chore/proof-';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 2 ** 28, ...opts });
const git = (...a) => run('git', a, { env: { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') } }).trim();
const why = (e) => String(e.stderr || e.message).trim().split('\n').pop();
const ext = (f) => path.extname(f).slice(1).toLowerCase();
const slug = git('remote', 'get-url', 'origin').replace(/\.git$/, '').split(/[/:]/).slice(-2).join('/');

function upload(file, name) {
  const id = run('gh', ['api', `repos/${slug}`, '-q', '.id']).trim();
  const url = run('gh', ['api', '-X', 'POST', `https://uploads.github.com/user-attachments/assets?name=${name}&content_type=${TYPES[ext(file)]}&repository_id=${id}`,
    '-H', 'Content-Type: application/octet-stream', '--input', file, '-q', '.url']).trim();
  if (!/^https:\/\//.test(url)) throw new Error('GitHub returned no link');
  return url;
}
const text = (when, url, file) => `**${when === 'before' ? 'Before' : 'After'}**\n\n${TYPES[ext(file)].startsWith('video') ? url : `![${when}](${url})`}\n`;
const save = (issue, when, url) => run('bd', ['update', issue, '--set-metadata', `link_${when}=${url}`]);

function collect() {
  const waiting = git('ls-remote', '--heads', 'origin', `${WAITING}*`).split('\n').filter(Boolean).map((l) => l.split(/\s+/));
  const byIssue = {};
  let failed = 0;
  for (const [sha, ref] of waiting) {
    const branch = ref.replace('refs/heads/', '');
    const [, issue, when] = branch.slice(WAITING.length).match(/^(.+)-(before|after)$/) || [];
    if (!issue) continue;
    try {
      git('fetch', '-q', 'origin', ref);
      const name = git('ls-tree', '--name-only', sha);
      if (name.includes('\n') || !TYPES[ext(name)]) throw new Error('the branch does not hold one video or picture');
      const file = path.join(tmp, path.basename(name));
      fs.writeFileSync(file, run('git', ['cat-file', 'blob', `${sha}:${name}`], { encoding: 'buffer' }));
      const url = upload(file, name);
      save(issue, when, url);
      (byIssue[issue] ||= []).push({ when, branch, text: text(when, url, file) });
    } catch (e) { failed++; console.error(`${branch}: ${why(e)}`); }
  }
  for (const [issue, items] of Object.entries(byIssue)) {
    const body = items.sort((a, b) => b.when.localeCompare(a.when)).map((i) => i.text).join('\n');
    try {
      const pr = (JSON.parse(run('bd', ['show', issue, '--json']))[0].metadata || {}).link_pr;
      if (pr) run('gh', ['pr', 'comment', pr, '--body', body]);
      console.log(pr ? `${issue}: posted on ${pr}` : `${issue}: no link_pr on the issue. Put this in the PR:\n\n${body}`);
      for (const i of items) git('push', '-q', 'origin', '--delete', i.branch);
    } catch (e) { failed++; console.error(`${issue}: ${why(e)}`); }
  }
  if (!waiting.length) console.log('Nothing is waiting.');
  process.exitCode = failed ? 1 : 0;
}

function keep(issue, when, file) {
  const name = `${when}.${ext(file)}`;
  let url, waiting = false;
  try { url = upload(file, name); }
  catch (e) {
    console.error(`GitHub did not take the upload from here (${why(e)}). Saving it on a branch.`);
    const branch = `${WAITING}${issue}-${when}`;
    git('read-tree', '--empty');
    git('update-index', '--add', '--cacheinfo', `100644,${git('hash-object', '-w', '--no-filters', path.resolve(file))},${name}`);
    const sha = git('commit-tree', git('write-tree'), '-m', `chore: ${when} of ${issue} [skip ci]`);
    git('push', '-q', '--force', 'origin', `${sha}:refs/heads/${branch}`);
    waiting = true;
    url = `https://github.com/${slug}/blob/${sha}/${name}`;
    console.log(`Waiting on ${branch}. It shows in the PR after \`proof.mjs --collect\` runs on a computer signed in to gh.`);
  }
  console.log(text(when, url, file));
  try { save(issue, when, url); }
  catch (e) {
    if (!waiting) throw e;
    console.error(`Link not on the issue yet (${why(e)}). --collect sets it.`);
  }
}

const [issue, when, file] = process.argv.slice(2);
if (issue === '--collect') collect();
else if (/^[\w.-]+$/.test(issue || '') && ['before', 'after'].includes(when) && TYPES[ext(file || '')] && fs.existsSync(file) && fs.statSync(file).size) {
  try { keep(issue, when, file); } catch (e) { console.error(`Not finished: ${why(e)}`); process.exitCode = 1; }
} else {
  console.error('Usage: proof.mjs <issue> before|after <file.webm|mp4|mov|png|jpg>\n       proof.mjs --collect');
  process.exitCode = 1;
}
