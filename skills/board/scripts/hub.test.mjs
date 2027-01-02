#!/usr/bin/env node
// hub.test.mjs (cp-uxye) — hub.mjs builds one page from a project list.
// board.mjs is replaced by a stub (BOARD_MJS) so the test needs no bd, gh or repo.
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'hub-test-'));
try {
  const code = join(tmp, 'code');
  mkdirSync(join(code, 'repo-a'), { recursive: true });
  mkdirSync(join(code, 'repo-b'), { recursive: true });
  // Logos live beside the project list, not in the repos.
  mkdirSync(join(tmp, 'logos'), { recursive: true });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>';
  writeFileSync(join(tmp, 'logos', 'a.svg'), svg);
  writeFileSync(join(tmp, 'logos', 'a.dark.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  // Stub board.mjs: writes a board without a doctype and with a terminal colour code, like a real one can.
  const stub = join(tmp, 'board-stub.mjs');
  writeFileSync(stub, `import { writeFileSync } from 'node:fs';
const a = process.argv.slice(2); const out = a[a.indexOf('--out') + 1]; const name = a[a.indexOf('--name') + 1];
writeFileSync(out, '<html><body><h1>' + name + '</h1><p>\\u001b[31mred\\u001b[0m</p>' +
  '<div class="tile ready"><div class="n">3</div></div><div class="tile done"><div class="n">5</div></div></body></html>');
console.log(JSON.stringify({ lanes: { ready: 3, done: 5 } }));`);
  const cfg = {
    title: 'Test Title XYZ', lead: 'Test lead XYZ.', codeDir: code,
    groups: [
      { id: 'g1', name: 'Group One', blurb: 'First.', boards: [
        { name: 'Repo A', mark: 'RA', dir: 'repo-a', acc: '#336699', what: 'A.', logo: 'logos/a.svg', logoDark: 'logos/a.dark.png' },
        { name: 'Repo B', slug: 'fixed-b', mark: 'RB', dir: 'repo-b', acc: '#993366', what: 'B.', logo: 'logos/missing.svg' }] },
      { id: 'g2', name: 'Group Two', blurb: 'Second.', boards: [
        { name: 'Elsewhere', mark: 'EL', external: 'https://example.com/board', acc: '#669933', what: 'E.', externalNote: 'Lives elsewhere.' }] },
    ],
  };
  const cfgPath = join(tmp, 'projects.json');
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const out = join(tmp, 'out');
  const run = (...extra) => spawnSync(process.execPath, [join(HERE, 'hub.mjs'), '--config', cfgPath, '--out', out, ...extra],
    { encoding: 'utf8', env: { ...process.env, BOARD_MJS: stub } });

  // Full build.
  let r = run();
  assert.strictEqual(r.status, 0, r.stderr);
  const summary = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.deepStrictEqual(summary.rebuilt, ['repo-a', 'fixed-b'], 'a set slug wins over the name');
  assert.deepStrictEqual(summary.failed, []);
  const board = readFileSync(join(out, 'boards', 'repo-a.html'), 'utf8');
  assert.ok(/^<!doctype html>/i.test(board), 'board gets a doctype');
  assert.ok(!board.includes('\u001b'), 'terminal colour codes are stripped');
  const data = JSON.parse(readFileSync(join(out, 'data', 'boards.json'), 'utf8'));
  assert.strictEqual(data.page.title, 'Test Title XYZ');
  assert.strictEqual(data.boards.length, 3);
  const a = data.boards.find(b => b.slug === 'repo-a');
  assert.deepStrictEqual(a.lanes, { ready: 3, done: 5 });
  assert.strictEqual(a.boardFile, 'boards/repo-a.html');
  // Logos are read from the repo and inlined as data: URIs, since the page cannot load remote images.
  assert.strictEqual(a.logo, 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
  assert.strictEqual(a.logoDark, 'data:image/png;base64,iVBORw==');
  const b = data.boards.find(x => x.slug === 'fixed-b');
  assert.ok(!('logo' in b), 'a missing logo file falls back to the mark');
  assert.ok(/fixed-b|Repo B/.test(r.stderr) && /missing\.svg/.test(r.stderr), 'a missing logo is reported');
  assert.ok(!('logo' in data.boards.find(x => x.slug === 'elsewhere')), 'no logo field when none is set');
  const ext = data.boards.find(b => b.slug === 'elsewhere');
  assert.strictEqual(ext.boardFile, null);
  assert.strictEqual(ext.external, 'https://example.com/board');
  const index = readFileSync(join(out, 'index.html'), 'utf8');
  assert.ok(index.includes('Test Title XYZ') && index.includes('Test lead XYZ.'), 'page text comes from the config');
  assert.ok(!index.includes('/*__DATA__*/null'), 'data is inlined');

  // A check-in rebuilds one board; the other keeps its lanes, read back from its page.
  // A logo taken out of the config is gone too, not carried over from the last build.
  delete cfg.groups[0].boards[0].logoDark;
  writeFileSync(cfgPath, JSON.stringify(cfg));
  r = run('--only', 'fixed-b');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim().split('\n').pop()).rebuilt, ['fixed-b']);
  const data2 = JSON.parse(readFileSync(join(out, 'data', 'boards.json'), 'utf8'));
  assert.deepStrictEqual(data2.boards.find(b => b.slug === 'repo-a').lanes, { ready: 3, done: 5 });
  assert.ok(data2.boards.find(b => b.slug === 'repo-a').logo, 'a board not rebuilt keeps its logo');
  assert.ok(!('logoDark' in data2.boards.find(b => b.slug === 'repo-a')), 'a removed logo is not carried over');
  assert.ok(!/logoDark/.test(r.stderr), 'an old data: URI is never read as a path');

  // The template carries no user-specific links: everything specific comes from the config.
  const tpl = readFileSync(join(HERE, 'hub.template.html'), 'utf8');
  assert.ok(!/claude\.ai\/artifact\//.test(tpl), 'no artifact links in the template');
  assert.ok(tpl.includes('/*__DATA__*/null'), 'template has the data slot');
  assert.ok(/b\.logo/.test(tpl) && /b\.logoDark/.test(tpl), 'template draws logos');

  // No config is an error, not a crash.
  r = spawnSync(process.execPath, [join(HERE, 'hub.mjs')], { encoding: 'utf8', env: { ...process.env, BOARD_HUB_CONFIG: '' } });
  assert.strictEqual(r.status, 2);
  assert.ok(existsSync(join(out, 'index.html')));
  console.log('hub.test.mjs: ok');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
