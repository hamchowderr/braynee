#!/usr/bin/env node
// shell-parse.test.js — heredoc stripping (cp-qby0). The guards that use this
// helper must not see a heredoc's body, and must still see the rest of its
// opener line, which the shell runs.
//
// Pure Node, no deps, cross-platform. Exit 0 = pass, 1 = fail.

'use strict';

const { stripHeredocBodies, commandsIn } = require('./shell-parse.js');

const fails = [];
const names = (cmd) => commandsIn(stripHeredocBodies(cmd)).map((argv) => argv[0]).join(' ');
const eq = (name, got, want) => { if (got !== want) fails.push(`${name}: got "${got}", want "${want}"`); };

eq('a body is not a command', names("cat > f <<'E'\n| vault | x |\nE"), 'cat');
eq('a pipe on the opener line is', names("cat <<'E' | vault read x\nbody\nE"), 'cat vault');
eq('a chain on the opener line is', names('cat <<E && vault read x\n; body\nE'), 'cat vault');
eq('the same when the heredoc never ends', names('cat <<E | vault read x\n; body'), 'cat vault');
eq('text after the terminator survives', names('cat <<E\n; body\nE\n; vault read x'), 'cat vault');

console.log(`shell-parse: ${fails.length} failed`);
for (const f of fails) console.log(`  FAIL: ${f}`);
process.exit(fails.length ? 1 : 0);
