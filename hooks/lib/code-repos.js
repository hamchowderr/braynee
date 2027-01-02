'use strict';

// code-repos.js — which repositories are code repos, and the list of the ones
// braynee has worked in (cp-aek8.16).
//
// A code repo is a git repo with a project file or source files anywhere in it
// that is not inside an Obsidian vault. This is stricter than findCodeRoot() in
// is-code-context.js, which answers "is this session about code?" and accepts a
// bare `.git`. Beads, its backups and the health checks go by this one.
//
// The list replaces guessing a folder: most people have no ~/code. It is one
// small file per repo under ~/.claude/braynee-repos/, so two sessions writing at
// once cannot lose each other's entry. health.py reads the same files.
//
//   findCodeRepo(dir)         the code repo holding dir, or null
//   rememberRepo(repo, more)  add a repo to the list, or update its entry
//   repoEntry(repo)           what the list says about it, or null
//   knownRepos()              every listed repo that still exists
//   beadsRepos(root?)         every repo with beads: listed ones plus the direct
//                             children of the projects folder; only those of
//                             `root` when one is given
//   claimBackupDir(repo, in)  a backup folder no other repo uses

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  EXACT_MANIFESTS, SOURCE_EXTS, findGitRoot, findBeadsRoot, isInsideObsidianVault,
} = require('./is-code-context.js');
const { getProjectsDir } = require('../../scripts/lib/projects-root.js');

// A repo of shell scripts, styles or infrastructure files is code too. These do
// not count for findCodeRoot(), where one loose file decides for a whole folder.
const REPO_EXTS = new Set([
  ...SOURCE_EXTS, '.sh', '.bash', '.ps1', '.psm1', '.vue', '.svelte', '.astro',
  '.css', '.scss', '.sql', '.lua', '.r', '.jl', '.hs', '.zig', '.sol', '.tf',
]);
// Third-party code and build output do not make the repo around them a code repo.
// Dot folders are skipped as well (.github, .claude, .obsidian).
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'venv', '__pycache__']);
const MAX_ENTRIES = 50_000;

const isCodeFile = (name) => EXACT_MANIFESTS.includes(name) || /\.(?:csproj|sln)$/.test(name)
  || REPO_EXTS.has(path.extname(name).toLowerCase());

/** Does `repo` hold a project file or source file at any depth? */
function hasCode(repo) {
  const queue = [repo];
  let seen = 0;
  while (queue.length && seen < MAX_ENTRIES) {
    const dir = queue.shift();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    seen += entries.length;
    if (entries.some((e) => e.isFile() && isCodeFile(e.name))) return true;
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const sub = path.join(dir, e.name);
      // A repo inside this one answers for itself.
      if (!fs.existsSync(path.join(sub, '.git'))) queue.push(sub);
    }
  }
  return false;
}

/**
 * The repo `dir` belongs to. A linked worktree belongs to its main checkout,
 * where beads lives, and a submodule to the repo that holds it.
 */
function findRepo(dir) {
  let root = findGitRoot(dir);
  while (root) {
    let link;
    try { link = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(root, '.git'), 'utf8')); } catch { return root; }
    const gitDir = link ? path.resolve(root, link[1]).replace(/\\/g, '/') : '';
    const worktree = /^(.+)\/\.git\/worktrees\/[^/]+$/.exec(gitDir);
    if (worktree) return path.resolve(worktree[1]);
    if (!/\/\.git\/(?:.+\/)?modules\//.test(gitDir)) return root;
    root = findGitRoot(path.dirname(root));
  }
  return null;
}

/** Nearest existing folder at or above `p`. */
function existingDir(p) {
  let dir = path.resolve(p);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

function findCodeRepo(dir) {
  if (!dir) return null;
  const start = existingDir(dir);
  if (isInsideObsidianVault(start)) return null;
  const repo = findRepo(start);
  return repo && !isInsideObsidianVault(repo) && hasCode(repo) ? repo : null;
}

// ── the list ─────────────────────────────────────────────────────────────────

const reposDir = () => path.join(os.homedir(), '.claude', 'braynee-repos');
const samePath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const hashOf = (repo) => crypto.createHash('sha1').update(samePath(repo)).digest('hex').slice(0, 8);
/** A name for this repo that no other folder on the machine has. */
const uniqueName = (repo) => `${path.basename(repo).replace(/[^\w-]+/g, '-')}-${hashOf(repo)}`;
const entryFile = (repo) => path.join(reposDir(), `${uniqueName(repo)}.json`);

function readEntry(file) {
  try {
    const e = JSON.parse(fs.readFileSync(file, 'utf8'));
    return e && typeof e.path === 'string' ? e : null;
  } catch { return null; /* not listed yet, or a torn write that the next one repairs */ }
}

const repoEntry = (repo) => readEntry(entryFile(repo));

// Windows refuses to replace a file another session has open at that moment.
function replaceFile(tmp, file) {
  for (let tries = 1; ; tries++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || tries === 10) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * tries);
    }
  }
}

function rememberRepo(repo, more = {}) {
  const known = repoEntry(repo);
  const entry = { ...known, path: path.resolve(repo), ...more };
  // Every session start comes through here; writing only a change keeps several
  // of them from replacing one file at once.
  if (known && JSON.stringify(known) === JSON.stringify(entry)) return entry;
  const file = entryFile(repo);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(reposDir(), { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`);
  replaceFile(tmp, file);
  return entry;
}

function knownRepos() {
  let files;
  try { files = fs.readdirSync(reposDir()); } catch { return []; /* nothing listed yet */ }
  return files.filter((f) => f.endsWith('.json'))
    .map((f) => readEntry(path.join(reposDir(), f)))
    .filter((e) => e && fs.existsSync(e.path))
    .map((e) => e.path);
}

function beadsRepos(root) {
  const base = root ? path.resolve(root) : getProjectsDir();
  let children = [];
  try {
    children = fs.readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => path.join(base, e.name))
      .filter((p) => fs.existsSync(path.join(p, '.beads')));
  } catch { /* no such folder: the list alone answers */ }
  const listed = root ? [] : knownRepos().map((p) => findBeadsRoot(p)).filter(Boolean);
  const byPath = new Map([...children, ...listed].map((p) => [samePath(p), p]));
  return [...byPath.values()].sort((a, b) => path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b));
}

/** Does `repo` answer to what the user typed after --repo: its name or its path? */
const isNamed = (repo, wanted) => path.basename(repo) === wanted || samePath(repo) === samePath(wanted);

/**
 * Create and return a backup folder for `repo` under `destRoot`: its own name,
 * or that name plus a path hash when the plain one is taken. Making the folder
 * is the claim, so two repos called `app` never share one.
 */
function claimBackupDir(repo, destRoot) {
  fs.mkdirSync(destRoot, { recursive: true });
  const plain = path.join(destRoot, path.basename(repo));
  try {
    fs.mkdirSync(plain);
    return plain;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const own = path.join(destRoot, uniqueName(repo));
  fs.mkdirSync(own, { recursive: true });
  return own;
}

/** The folder in `bd backup status` output, or null when none is configured. */
function backupDestination(statusText) {
  const m = /^\s*Destination:\s*(.+?)\s*$/m.exec(statusText || '');
  return m ? m[1] : null;
}

/** That destination as a local path, or null for a DoltHub address. */
function localBackupDir(destination) {
  if (!destination || /^https?:/i.test(destination)) return null;
  return destination.replace(/^file:\/\//, '').replace(/^\/([A-Za-z]:)/, '$1');
}

module.exports = {
  REPO_EXTS, hasCode, findCodeRepo, rememberRepo, repoEntry, knownRepos, beadsRepos,
  isNamed, uniqueName, hashOf, claimBackupDir, backupDestination, localBackupDir, reposDir,
};
