#!/usr/bin/env node
// reinject-after-compact.js
// Hook: Re-injects critical context after auto-compaction
// Runs on SessionStart with "compact" matcher (cross-platform replacement for ps1)
// Reads dynamic snapshot from pre-compact-snapshot.js if available
// Stdout is added to Claude's context

const fs = require('fs');
const os = require('os');
const path = require('path');

// Read and discard stdin
let _stdin = '';
process.stdin.on('data', (c) => { _stdin += c; });
process.stdin.on('end', () => emit());

// If stdin is closed/empty, emit immediately after a tick
if (process.stdin.isTTY) emit();

function emit() {
  // Static reminders that always apply. cp-paj9: never restate the user's own
  // rules here — a copy injected after compaction is the newest instruction in
  // context and overrides the real file when the two drift apart.
  process.stdout.write(`REMINDERS AFTER COMPACTION:
- CLAUDE.md, rules and memory still apply. When a rule matters, re-read its file instead of trusting the summary.
- Do ONLY what was explicitly asked. Don't expand scope.
- Destructive commands (rm -rf, git reset --hard, DROP TABLE, etc.): explain and confirm before executing.
- When working on tasks: use beads (bd ready / bd update / bd close) — beads is the source of truth.
- Keep updating the active session note (Decisions, Progress, Blockers) as you work.
`);

  // Dynamic snapshot from PreCompact hook
  const snapshotPath = path.join(os.homedir(), '.claude', 'compact-snapshot.json');
  if (!fs.existsSync(snapshotPath)) { process.exit(0); }

  let snapshot;
  try {
    snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  } catch {
    process.exit(0);
  }

  // Only use snapshot if it's less than 30 minutes old
  const ageMin = (Date.now() - new Date(snapshot.timestamp).getTime()) / 1000 / 60;
  if (!Number.isFinite(ageMin) || ageMin >= 30) { process.exit(0); }

  const out = [];
  out.push('');
  out.push('=== SESSION STATE (restored after compaction) ===');
  if (snapshot.projectName) out.push(`Project: ${snapshot.projectName}`);
  if (snapshot.branch) out.push(`Branch: ${snapshot.branch}`);

  // Active session note content
  if (snapshot.sessionNotePath && fs.existsSync(snapshot.sessionNotePath)) {
    try {
      const note = fs.readFileSync(snapshot.sessionNotePath, 'utf8');
      out.push('');
      out.push(`── ACTIVE SESSION: ${snapshot.sessionNoteFilename} ──`);
      const sections = ['Goal', 'Decisions', 'Progress', 'Blockers', 'Context'];
      for (const section of sections) {
        const re = new RegExp(`## ${section}\\s*\\n([\\s\\S]*?)(?=\\n## |$)`, 'm');
        const m = note.match(re);
        if (!m) continue;
        const body = m[1].trim();
        if (!body || /^\(none|^\(waiting|^\(session just/.test(body)) continue;
        out.push('');
        out.push(`[${section}]`);
        const lines = body.split('\n');
        if (lines.length > 15) {
          out.push(...lines.slice(0, 15));
          out.push('  ... (truncated)');
        } else {
          out.push(...lines);
        }
      }
      out.push('');
      // Taken from the resolved path, which includes the project folder. A note
      // outside 2. Areas/Sessions prints its full path.
      const full = snapshot.sessionNotePath.replace(/\\/g, '/');
      const at = full.lastIndexOf('/2. Areas/Sessions/');
      out.push(`Session file: ${at === -1 ? full : full.slice(at + 1)}`);
      out.push('── END SESSION NOTE ──');
    } catch (e) {
      // Silently skipping means the post-compact context is missing exactly
      // the session note it exists to restore.
      try {
        require(path.join(__dirname, 'lib', 'hook-logger.js'))
          .debug('reinject-after-compact', `session note unreadable: ${e && e.message}`);
      } catch { /* logging must never break reinjection */ }
    }
  } else if (snapshot.sessionNoteFilename) {
    out.push(`Active session: ${snapshot.sessionNoteFilename} (file not found)`);
  }

  // Vault project context
  if (snapshot.vaultContext && snapshot.vaultContextProject) {
    out.push('');
    out.push(`=== VAULT CONTEXT (${snapshot.vaultContextProject}) ===`);
    out.push(snapshot.vaultContext);
    out.push('=== END VAULT CONTEXT ===');
  }

  out.push('=== END SESSION STATE ===');
  process.stdout.write(out.join('\n') + '\n');
  process.exit(0);
}
