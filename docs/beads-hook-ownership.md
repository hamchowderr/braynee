# Beads hook ownership: braynee vs bd

Two hook layers act on the same repos (cp-uif3.6). braynee's Claude Code hooks
see what the **agent** does: tool calls, session boundaries. bd's git hooks
(`bd hooks install`, managed sections in `.beads/hooks/`, `core.hooksPath`) see
what **git** does, for every committer. This page records which layer owns each
concern, so a change in one doesn't silently duplicate or fight the other.

Verified against bd 1.3.4 and beads source `cmd/bd/hooks.go` (2026-11-27). The hook
audit and the `Executed-By` row were checked on bd 1.5.1 (2027-01-02).

## What bd's git hooks actually do

| git hook | bd behaviour |
|---|---|
| `pre-commit` | runs a chained hook, then exports `issues.jsonl` for the commit |
| `post-merge` | chained hook, then imports `issues.jsonl` |
| `post-checkout` | chained hook; on a branch switch with no Dolt remote, imports `issues.jsonl` |
| `pre-push` | chained hook only |
| `prepare-commit-msg` | appends `Executed-By: <actor>` **only when `BD_ACTOR` is set**; skips merges and messages that already have one |
| `commit-msg` | not touched by bd; braynee's commitlint section owns it (`scripts/lib/commit-hooks-core.js`) |

bd ships no branch naming, no protected-branch guard, no commit cadence, no
close gating and no status mirroring. Those are braynee's alone.

## Ownership map

| Concern | Owner | Notes |
|---|---|---|
| Branch on claim | braynee `beads-claim-to-branch.js` | bd has no equivalent. |
| No work on `main` | braynee `check-no-main-push.js` | Agent-side only. Humans are covered by GitHub rulesets, not a git hook. |
| Branch name format | braynee `branch-name-check.js` | Warning only. |
| Commit message format | braynee `commit-format-check.js` (agent) + braynee commitlint on `commit-msg` (everyone) | bd's trailer lands first (prepare-commit-msg runs before commit-msg), so commitlint must accept trailers; it does. |
| Agent identity on **bd changes** | braynee `beads-actor-sign.js` (`--actor claude` / `claude/<type>`) | bd records it; braynee only supplies the value. |
| Agent identity on **commits** | **bd** `prepare-commit-msg` | braynee only sets `BD_ACTOR=claude` in Claude's shell (`beads-commit-actor.js`, via `$CLAUDE_ENV_FILE`). No braynee commit hook writes `Executed-By`, and agents add no signature trailer of their own. |
| Commit cadence | braynee `commit-cadence-nudge.js` | |
| Verify before close | braynee `beads-close-gate.js` | |
| Execution metadata values | **bd** docs (core-concepts/metadata) | `hooks/lib/execution-metadata.js` holds the list; `beads-claim-gate.js` refuses a value outside it. braynee's earlier values pass with the command that replaces them; `scripts/convert-execution-metadata.mjs` converts a repo. |
| Plan before claim | braynee `beads-claim-gate.js` + bd `validation.on-create=error` (set by `check-beads-init.js`) | bd refuses an issue without sections at create; braynee refuses a claim on one that was never planned. Complementary, not duplicate. |
| One thread per issue | braynee `beads-claim-gate.js` (syncs, then refuses an issue another thread holds) + `beads-claim-sync.js` (marks and publishes the claim) | bd's `--claim` is atomic per database and per actor; every Claude thread is the actor `claude`, and cloud threads each have their own database. |
| Finish or hand off a claim | braynee `beads-stop-check.js` + `lib/landing.js` | After a push or a new PR, tells the thread once that it still holds its issue. `bd prime` lists the closing steps at session start only. |
| Status mirror (session note, active-issue.json) | braynee `beads-status-sync.js` | Claude's todo list is never mirrored. |
| PR ↔ issue link | braynee `beads-pr-external-ref.js` + `pr-standards.yml` in CI | |
| `issues.jsonl` freshness | **bd** (`export.auto: true` + `pre-commit` export) | braynee's `check-beads-init.js` only makes sure `export.auto` is on, and `beads-commit-actor.js` sets `BD_EXPORT_INTERVAL=1ms` in Claude's shell so each change is saved at once. |
| Backups | braynee `beads-dr-sync.js` / `scripts/beads-dr.mjs` | bd's backup is manual; braynee schedules it for every repo it has worked in, listed in `~/.claude/braynee-repos/`, wherever they are kept. |
| Merge-queue serialisation | **bd** `merge-slot` | Used by `agents/autopilot.md` around the rebase step. braynee filters the `gt:slot` bead out of its work surfaces. |

### Superseded by native bd behaviour

- None of braynee's hooks wrote `Executed-By` themselves, so nothing is removed;
  the trailer now comes from bd and braynee only provides `BD_ACTOR`.
- The "stale `issues.jsonl`" workaround is gone since cp-uif3.1: bd's own
  `export.auto` and `pre-commit` export keep it current.

No duplication or conflict was found. The one ordering dependency is the one
above: bd's trailer is written before commitlint validates the message.

## Hook audit

Every Claude Code hook of braynee's that runs on beads, checked against what bd and
`bd prime` already do.

| Hook | Decision | Reason |
|---|---|---|
| `check-beads-init.js` | keep | bd has no automatic init. Runs when a session opens in a code repo and after the first edit or commit in one, so a repo worked on from a parent folder gets beads too. Notes-only repos, vaults and folders without git are left alone (`lib/code-repos.js`). `bd init` commits whatever is staged, so the hook waits until nothing is. Uses `--skip-agents`, so bd writes no `AGENTS.md` or editor setup into the repo. |
| `beads-server-heal.js` | keep | bd does not recover a shared Dolt server whose port is wedged or held by another process. |
| `beads-dr-sync.js` | keep | `bd backup sync` runs only by hand. |
| `beads-version-check.js` | keep | bd records a version change but tells the agent only when asked (`bd upgrade status`); the hook also refreshes the git hooks. |
| `beads-commit-actor.js` | keep | Supplies the `BD_ACTOR` that bd's own trailer needs. |
| `beads-work-surface.js` | keep | `bd prime` lists commands, not the ready or claimed issues. |
| `beads-gate-check.js` | keep | bd closes a met gate only when `bd gate check` runs. |
| `beads-actor-sign.js` | keep | Without `--actor`, bd records the agent's changes under the person's git name. |
| `beads-claim-gate.js` | keep | `bd update --claim` does not check for a plan, metadata values or an open human gate. |
| `beads-claim-sync.js` | keep | A bd claim is atomic inside one database; this one publishes it to the others. |
| `beads-close-gate.js` | keep | bd closes an issue without evidence. |
| `beads-claim-to-branch.js` | keep | bd creates no branch. Off unless the repo turns it on. |
| `beads-status-sync.js` | keep | Writes the session note and `active-issue.json`, which bd does not know about. |
| `beads-pr-external-ref.js` | keep | bd does not see `gh pr create`. |
| `beads-dashboard-refresh.js` | keep | bd has no HTML view. |
| `commit-cadence-nudge.js` | keep | bd does not watch commits. |
| `beads-nudge.js` | keep | `bd prime` speaks at session start only. |
| `beads-stop-check.js` | keep | `bd prime` lists the closing steps at session start only. |

## Is reading `issues.jsonl` still worth it?

`hooks/lib/read-issues-jsonl.js` exists so routine hooks (Stop, PostToolUse,
statusline) read a file instead of spawning `bd`. Its original premise was load
on the shared Dolt server. That premise has weakened: repos now run embedded
Dolt (`dolt_mode: embedded` in `metadata.json`), and `export.auto` keeps the
file fresh. But the reasons that remain are still sufficient:

- An embedded Dolt database takes a process lock. Several Claude Code sessions
  in one repo, each running `bd list` on every Stop, contend on it.
- A file read costs no process spawn, where `bd` costs 100+ ms per call even warm.
- The file is repo-scoped by construction (the cp-o4g `--all` trap can't happen).

So the design stays: file reads for frequent read-only hooks; live `bd` only
where freshness to the last write matters (claim and close gates, work surface
at session start).

## JSON envelope (beads v2.0)

`BD_JSON_ENVELOPE=1` wraps every `--json` payload as
`{"data": <payload>, "schema_version": 1}`; it becomes the default in v2.0. A
legacy-only parser doesn't fail on it, it reads an empty list and goes quiet.
Every `bd --json` read in braynee now goes through `hooks/lib/bd-json.js`
(`parse`, `parseList`), or an equivalent inline `unwrapBd` in the board scripts,
which accept both shapes. `hooks/lib/bd-json.test.js` runs the installed bd in
both modes and checks they parse the same.
