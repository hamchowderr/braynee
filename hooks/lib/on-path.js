'use strict';

// on-path.js — is a command installed? Looks for its file instead of running it:
// with three sessions starting together `bd --version` took more than its 5 seconds
// on Windows, and 12 of 15 sessions were told bd is missing (2027-01-02).

const fs = require('fs');
const path = require('path');

function isOnPath(name, env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const key = Object.keys(env).find((k) => (win ? k.toUpperCase() : k) === 'PATH');
  const names = win ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => name + e.toLowerCase()) : [name];
  return String(env[key] || '').split(win ? ';' : ':').filter(Boolean).some((dir) => names.some((n) => {
    const file = path.join(dir.replace(/^"|"$/g, ''), n);
    try {
      if (!fs.statSync(file).isFile()) return false;
      if (!win) fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch { return false; }
  }));
}

module.exports = { isOnPath };
