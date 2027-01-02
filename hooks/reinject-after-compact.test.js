#!/usr/bin/env node
// reinject-after-compact.test.js — cp-h2m0.
//
// The session note path printed after a compact must be the one that exists,
// project folder included. Runs the real hook against a temp home and vault.
//
// Pure Node, no deps, cross-platform. Exit 0 = pass, 1 = fail.

'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = path.join(__dirname, 'reinject-after-compact.js');
const fails = [];
let pass = 0;
const ok = (name, cond) => { if (cond) pass++; else fails.push(name); };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reinject-'));
try {
  const home = path.join(root, 'home');
  const vault = path.join(root, 'vault');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });

  const sessionLine = (notePath) => {
    fs.mkdirSync(path.dirname(notePath), { recursive: true });
    fs.writeFileSync(notePath, '## Goal\nShip it\n');
    fs.writeFileSync(path.join(home, '.claude', 'compact-snapshot.json'), JSON.stringify({
      timestamp: new Date().toISOString(),
      projectName: 'Demo v2.0 App',
      sessionNotePath: notePath,
      sessionNoteFilename: path.basename(notePath),
    }));
    const r = spawnSync(process.execPath, [HOOK], {
      input: '{}', encoding: 'utf8', windowsHide: true,
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    return ((r.stdout || '').match(/^Session file: (.*)$/m) || [])[1];
  };

  const shown = sessionLine(path.join(vault, '2. Areas', 'Sessions', 'Demo v2.0 App', '2027-01-01-demo-code.md'));
  ok('prints the project folder, with its space and dot',
    shown === '2. Areas/Sessions/Demo v2.0 App/2027-01-01-demo-code.md');
  ok('the printed path exists in the vault', !!shown && fs.existsSync(path.join(vault, shown)));

  const elsewhere = path.join(root, 'notes', 'n.md');
  ok('a note outside the Sessions folder prints its full path',
    sessionLine(elsewhere) === elsewhere.replace(/\\/g, '/'));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`reinject-after-compact: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log(`  FAIL: ${f}`);
process.exit(fails.length ? 1 : 0);
