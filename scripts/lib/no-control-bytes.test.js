#!/usr/bin/env node
// no-control-bytes.test.js — cp-et0w.
//
// One raw control byte in a source file makes git treat it as binary: diffs show
// `Bin` and git grep and ripgrep skip it. Write such bytes as escapes (\x00).
//
// Pure Node, no deps, cross-platform. Exit 0 = pass, 1 = fail.

'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = /\.(js|mjs|cjs|ts|py)$|^bin\//;

// 1-based line of the first raw control byte, or 0. Tab, LF, VT, FF and CR are fine.
function controlByteLine(buf) {
  let line = 1;
  for (const b of buf) {
    if (b === 0x0a) line++;
    else if (b < 0x09 || (b >= 0x0e && b <= 0x1f)) return line;
  }
  return 0;
}

const fails = [];
if (controlByteLine(Buffer.from('a\nb\x00c')) !== 2) fails.push('a raw NUL is not detected');
if (controlByteLine(Buffer.from('a\x1f')) !== 1) fails.push('a raw 0x1f is not detected');
if (controlByteLine(Buffer.from('a\t\r\n\\x00')) !== 0) fails.push('ordinary text is flagged');

const ls = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
if (ls.status !== 0) {
  // An unpacked release has no git index to list.
  console.log('no-control-bytes: tree not checked (not a git checkout)');
} else {
  const files = ls.stdout.split('\0').filter((f) => SOURCE.test(f) && fs.existsSync(path.join(ROOT, f)));
  if (!files.length) fails.push('no source files found to check');
  for (const f of files) {
    const line = controlByteLine(fs.readFileSync(path.join(ROOT, f)));
    if (line) fails.push(`${f}:${line} has a raw control byte`);
  }
}

console.log(`no-control-bytes: ${fails.length} failed`);
for (const f of fails) console.log(`  FAIL: ${f}`);
process.exit(fails.length ? 1 : 0);
