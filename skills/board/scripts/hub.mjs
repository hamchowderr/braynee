#!/usr/bin/env node
// Board hub: one page that holds every repo's board.
// 1. runs board.mjs per repo into <out>/boards/<slug>.html
// 2. reads bd export + gh pr list per repo into <out>/data/boards.json
// 3. writes <out>/index.html: sidebar index, overview, one view per project group, one per board.
// Read-only against every repo. The project list lives in a config file outside this repo.
//
// node hub.mjs --config <projects.json> [--out <dir>] [--only slug1,slug2] [--skip-boards]
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(`Usage: node hub.mjs --config <projects.json> [--out <dir>] [--only slug1,slug2] [--skip-boards]

  --config       project list (JSON). Default: $BOARD_HUB_CONFIG.
  --out          output folder. Default: the config's "out", else ~/.claude/state/board-hub/out.
  --only         rebuild only these board slugs; the rest keep their last build.
  --skip-boards  refresh numbers and the index without regenerating board pages.

Config shape:
  { "title": "...", "lead": "...", "contentLead": "...", "contentLink": { "label": "...", "url": "..." },
    "codeDir": "C:/code", "hubUrl": "https://claude.ai/artifact/...", "out": "...",
    "groups": [ { "id": "x", "name": "X", "blurb": "...",
                  "boards": [ { "name": "Repo", "slug": "optional-stable-slug", "mark": "RP", "dir": "repo-folder", "acc": "#rrggbb", "what": "...",
                                "logo": "optional: logos/repo.svg, the brand's official file, relative to this file", "logoDark": "optional: official dark-theme logo" },
                              { "name": "Elsewhere", "mark": "EL", "external": "https://...", "acc": "#rrggbb", "what": "...", "externalNote": "..." } ] } ] }`);
  process.exit(0);
}
const CONFIG = opt('--config') || process.env.BOARD_HUB_CONFIG;
if (!CONFIG || !existsSync(CONFIG)) { console.error('hub: pass --config <projects.json> (see --help)'); process.exit(2); }
const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
const expand = (p) => p.replace(/^~(?=[\\/]|$)/, homedir());
const OUT = resolve(expand(opt('--out') || cfg.out || '~/.claude/state/board-hub/out'));
const CODE = expand(cfg.codeDir || '.');
const BOARD = process.env.BOARD_MJS || resolve(HERE, 'board.mjs');
const ONLY = opt('--only') ? opt('--only').split(',') : null;
const SKIP_BOARDS = argv.includes('--skip-boards');
const CONC = 4;

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const boards = cfg.groups.flatMap(g => g.boards.map(b => ({ ...b, group: g.id, slug: b.slug || slug(b.name) })));
mkdirSync(resolve(OUT, 'boards'), { recursive: true });
mkdirSync(resolve(OUT, 'data'), { recursive: true });

const sh = (cmd, args, cwd, timeout = 600000) => new Promise((res) => {
  execFile(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout }, (err, stdout) => res({ ok: !err, out: stdout || '', err }));
});
const unwrap = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'schema_version' in v && 'data' in v ? v.data : v);
const parse = (t, f) => { try { return unwrap(JSON.parse(t)); } catch { return f; } };
const week = (iso) => { const d = new Date(iso); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const dirOf = (b) => (isAbsolute(b.dir) ? b.dir : resolve(CODE, b.dir));
const boardPath = (b) => resolve(OUT, 'boards', b.slug + '.html');
// A logo is a file path, relative to the project list's folder. Use the brand's official file, kept beside
// the project list. The page cannot load remote images, so it is inlined as a data: URI.
// A missing file is reported and the board keeps its mark.
const MIME = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const logoUri = (b, key) => {
  if (!b[key]) return null;
  const f = isAbsolute(b[key]) ? b[key] : resolve(dirname(resolve(CONFIG)), b[key]);
  const type = MIME[f.split('.').pop().toLowerCase()];
  if (!type || !existsSync(f)) { console.error(`hub: ${b.name}: ${key} ${type ? 'not found' : 'is not an image'}: ${f}`); return null; }
  return `data:${type};base64,${readFileSync(f).toString('base64')}`;
};

async function makeBoard(b) {
  const dir = dirOf(b), out = boardPath(b);
  const base = [BOARD, dir, '--out', out, '--name', b.name, '--accent', b.acc];
  let r = await sh('node', [...base, '--activity-days', '30'], dir, 15 * 60000);
  if (!r.ok) { b.noActivity = true; r = await sh('node', [...base, '--no-activity'], dir, 10 * 60000); }
  b.boardOk = r.ok;
  if (r.ok && existsSync(out)) {
    let t = readFileSync(out, 'utf8');
    // Terminal colour codes pasted into issue text (ESC [ ... m) are refused by the artifact publisher: strip them.
    if (t.includes('\u001b')) t = t.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b/g, '');
    // Board pages are published as supporting files, which are served as written: give each a doctype, charset and viewport.
    if (!/^\s*<!doctype/i.test(t)) t = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n' + t;
    writeFileSync(out, t);
  }
  b.gen = parse(r.out.trim().split('\n').pop(), null);
  console.error(`${r.ok ? 'ok ' : 'ERR'} board ${b.name}${b.noActivity ? ' (no activity)' : ''}`);
}

async function stats(b) {
  const dir = dirOf(b);
  const ex = await sh('bd', ['export'], dir);
  const issues = ex.out.split('\n').filter(Boolean).map(l => parse(l, null)).filter(r => r && (r._type ?? 'issue') === 'issue' && r.id);
  let origin = ''; try { origin = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  const ownerRepo = (origin.match(/github\.com[:/]([^/]+\/[^/.]+?)(\.git)?$/) || [])[1] || '';
  let prs = [];
  if (ownerRepo) prs = parse((await sh('gh', ['pr', 'list', '--repo', ownerRepo, '--state', 'all', '--limit', '1000', '--json', 'number,createdAt,mergedAt,state'], dir)).out, []);
  const closed = {}, opened = {}, merged = {}, types = {};
  for (const i of issues) {
    types[i.issue_type || 'task'] = (types[i.issue_type || 'task'] || 0) + 1;
    if (i.created_at) opened[week(i.created_at)] = (opened[week(i.created_at)] || 0) + 1;
    if (i.status === 'closed' && i.closed_at) closed[week(i.closed_at)] = (closed[week(i.closed_at)] || 0) + 1;
  }
  for (const p of prs) if (p.mergedAt) merged[week(p.mergedAt)] = (merged[week(p.mergedAt)] || 0) + 1;
  const dates = issues.flatMap(i => [i.created_at, i.updated_at, i.closed_at]).filter(Boolean).sort();
  const epics = issues.filter(i => i.issue_type === 'epic' && i.status !== 'closed').map(e => {
    const kids = issues.filter(i => (i.dependencies || []).some(d => d.type === 'parent-child' && d.depends_on_id === e.id));
    return { id: e.id, title: e.title, done: kids.filter(k => k.status === 'closed').length, total: kids.length };
  });
  b.repo = ownerRepo || null;
  b.stats = {
    issues: issues.length, types, prefix: (issues[0]?.id.match(/^(.*)-[^-]+$/) || [])[1] || '',
    first: dates[0]?.slice(0, 10) || null, last: dates.at(-1)?.slice(0, 10) || null,
    prsMerged: prs.filter(p => p.mergedAt).length, prsOpen: prs.filter(p => p.state === 'OPEN').length,
    closedByWeek: closed, openedByWeek: opened, mergedByWeek: merged, openEpics: epics,
  };
  console.error(`ok  stats ${b.name}: ${issues.length} issues, ${b.stats.prsMerged} merged PRs`);
}

async function pool(items, fn) {
  const q = [...items]; await Promise.all(Array.from({ length: CONC }, async () => { while (q.length) await fn(q.shift()); }));
}

// Lanes come from the board page itself, so a run that skips some boards still reads their counts.
function lanesFromFile(b) {
  const f = boardPath(b);
  if (!existsSync(f)) return null;
  const lanes = {};
  for (const m of readFileSync(f, 'utf8').matchAll(/<div class="tile (\w+)"><div class="n">(\d+)<\/div>/g)) lanes[m[1]] = +m[2];
  return Object.keys(lanes).length ? lanes : null;
}

const unknown = ONLY ? ONLY.filter(s => !boards.some(b => b.slug === s)) : [];
if (unknown.length) console.error(`hub: not in config: ${unknown.join(', ')}`);
const local = boards.filter(b => b.dir && (!ONLY || ONLY.includes(b.slug)));
const dataPath = resolve(OUT, 'data', 'boards.json');
const prev = existsSync(dataPath) ? JSON.parse(readFileSync(dataPath, 'utf8')) : null;
const prevBy = new Map((prev?.boards || []).map(b => [b.slug, b]));
await pool(local, stats);
if (!SKIP_BOARDS) await pool(local, makeBoard);
// Boards not rebuilt this run keep their last numbers.
// Logos always come from the config, never from the last build.
for (const b of boards) if (b.dir && !local.includes(b)) {
  const { logo, logoDark, ...kept } = prevBy.get(b.slug) || {};
  Object.assign(b, { ...kept, ...b });
}
for (const b of local) if (SKIP_BOARDS && prevBy.get(b.slug)?.noActivity) b.noActivity = true;

const generatedAt = new Date().toISOString();
const generated = (b) => (b.gen ? generatedAt : b.generated || (b.dir && existsSync(boardPath(b)) ? statSync(boardPath(b)).mtime.toISOString() : null));
const data = {
  generatedAt,
  note: 'One record per repo tracker. lanes = board lanes at generation time. *ByWeek maps are keyed by the Monday (UTC) of each week.',
  page: { title: cfg.title || 'Beads Boards', eyebrow: cfg.eyebrow || '', lead: cfg.lead || '', contentLead: cfg.contentLead || '', contentLink: cfg.contentLink || null, guideLink: cfg.guideLink || null },
  groups: cfg.groups.map(g => ({ id: g.id, name: g.name, blurb: g.blurb })),
  boards: boards.map(b => ({
    slug: b.slug, name: b.name, group: b.group, what: b.what, accent: b.acc, mark: b.mark,
    ...Object.fromEntries(['logo', 'logoDark'].map(k => [k, logoUri(b, k)]).filter(([, v]) => v)),
    repo: b.repo || null, dir: b.dir || null, external: b.external || null,
    boardFile: b.dir ? `boards/${b.slug}.html` : null, lanes: b.gen?.lanes || (b.dir ? lanesFromFile(b) : null),
    noActivity: !!b.noActivity, generated: generated(b), ...(b.stats ? { stats: b.stats } : {}),
    ...(b.externalNote ? { externalNote: b.externalNote } : {}),
  })),
};
writeFileSync(dataPath, JSON.stringify(data, null, 1));
const tpl = readFileSync(resolve(HERE, 'hub.template.html'), 'utf8');
writeFileSync(resolve(OUT, 'index.html'), tpl.replace('/*__DATA__*/null', JSON.stringify(data).replace(/</g, '\\u003c')));
console.log(JSON.stringify({
  out: OUT, hubUrl: cfg.hubUrl || null, boards: boards.length, rebuilt: local.map(b => b.slug),
  failed: SKIP_BOARDS ? [] : local.filter(b => !b.boardOk).map(b => b.name), noActivity: local.filter(b => b.noActivity).map(b => b.name),
}));
