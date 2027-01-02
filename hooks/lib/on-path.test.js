#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isOnPath } = require('./on-path.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'on-path-'));
const empty = path.join(dir, 'empty'); fs.mkdirSync(empty);
const has = (name, files, env, platform) => {
  const d = fs.mkdtempSync(path.join(dir, 'd'));
  for (const [f, mode] of files) fs.writeFileSync(path.join(d, f), '', { mode });
  return isOnPath(name, { ...env(d) }, platform);
};
try {
  // Windows: every PATHEXT ending, whatever the variable's case; a bare file is no command.
  for (const f of ['bd.exe', 'bd.cmd']) assert.strictEqual(has('bd', [[f, 0o644]], (d) => ({ Path: `${empty};${d}` }), 'win32'), true, f);
  assert.strictEqual(has('bd', [['bd', 0o755]], (d) => ({ Path: d }), 'win32'), false);
  if (process.platform !== 'win32') {
    assert.strictEqual(has('bd', [['bd', 0o755]], (d) => ({ PATH: `${empty}:${d}` }), 'linux'), true);
    assert.strictEqual(has('bd', [['bd', 0o644]], (d) => ({ PATH: d }), 'linux'), false, 'not executable');
    fs.mkdirSync(path.join(empty, 'bd'));
    assert.strictEqual(isOnPath('bd', { PATH: empty }, 'linux'), false, 'a folder');
  }
  assert.strictEqual(isOnPath('bd', {}), false);
  assert.strictEqual(isOnPath('node', { PATH: path.dirname(process.execPath), PATHEXT: '.EXE' }), true);
  console.log('on-path: passed');
} catch (e) { console.log(`not ok - ${e.message}`); process.exitCode = 1; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
