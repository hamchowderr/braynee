---
name: board
description: >
  Build or refresh the beads boards — one published Artifact holding every
  repo's board: an overview and one view per project, and per repo the status
  tiles, open PRs and deploys, epic progress, a board per milestone, the
  build-order diagram, a full record per issue, derived check-ins, an activity
  log of who changed what, and a done archive. Every board is identical except
  its accent colour. Use when the user says "board", "update the board", "show
  the beads visually", "publish the backlog", "refresh the artifact", or at a
  check-in in a beads-tracked repo: after seeding, after a PR is opened, after
  a merge or close.
argument-hint: "[repo path] (defaults to the current repo)"
allowed-tools: Bash(node:*), Bash(bd:*), Bash(gh:*), Bash(git:*)
---

# Board — every repo's beads board in one page

`scripts/board.mjs` turns a repo's beads data into one self-contained HTML page.
`scripts/hub.mjs` runs it for every repo in a project list and builds one page
that holds all of them: a sidebar index, an overview, one view per project
group, and one view per board. That page is published as **one Artifact**.
Never publish a board as its own Artifact: an artifact cannot show another
artifact (claude.ai artifact pages only allow claude.ai itself to frame them),
so a separate board page is a duplicate of the one in the hub.

Both scripts are **read-only** against the repos: they run `bd export`,
`bd comments`, `gh pr list` and `gh api` inside each repo and write outside it.
They never change bd data.

## The project list

The project list is a JSON file kept outside this plugin, because it names the
user's projects. Its path is in `$BOARD_HUB_CONFIG`. It holds the page title and
lead, `codeDir` (where the repos live), `hubUrl` (the one Artifact), `out` (the
build folder) and the groups with their boards (`name`, `mark`, `dir`, `acc`,
`what`). `node "<skill dir>/scripts/hub.mjs" --help` prints the full shape.

A board may set `logo` (and `logoDark`): a path, relative to the project list,
to the brand's **official** logo file, kept beside the project list. Take it
from the brand's own source (its WordPress.org plugin icon, its website's
icon), never an icon drawn for a repo. Without a logo the board shows its mark.

## When to run it

- Right after issues are seeded (`prd-seed`, `bd mol pour`, a manual batch).
- At every check-in: a PR opened, a PR merged, an issue closed or reopened.
- Whenever the user asks to see or refresh the boards.

## Steps

1. **Find the repo's slug.** The slug is the board name in lower case with
   dashes (`Billing API` → `billing-api`). If the repo is not in the project
   list yet, add a board entry to the right group: name, a 2–3 letter mark, the
   folder under `codeDir`, an accent colour, and one sentence on what it is.
2. **Build** that board:

   ```bash
   node "<skill dir>/scripts/hub.mjs" --config "$BOARD_HUB_CONFIG" --only <slug>
   ```

   `--only` takes a comma list; leave it out to rebuild every board.
   `--skip-boards` refreshes the numbers and the index without regenerating
   board pages. Activity history is read for the last 30 days and cached
   outside the repo; a repo whose history fails gets a board without the
   Activity view. The script prints one JSON line with `out`, `hubUrl`, the
   boards rebuilt and any failures. Check each rebuilt board's lane total
   against `bd list --all` before publishing.
3. **Publish** to the hub only: Artifact `read` on `hubUrl` (a republish is
   read-then-send), then `publish` with `url` set to `hubUrl`, `file_path` set
   to `<out>/index.html`, and `files` mapping `data/boards.json` and
   `boards/<slug>.html` for each rebuilt board to their files under `<out>`.
   Files left out stay as they are on the page.

The `board.mjs` options below apply when it is run on its own, for example to
preview one board locally. `hub.mjs` passes the name and accent from the
project list.

- `--accent <#rrggbb>` sets the project colour.
- `--name "<Project>"` overrides the name. The default is the repo folder name
  in title case.
- `--log <file.json>` merges an older hand-kept log (`[{ "at", "note" }]`)
  into the check-ins.
- `--activity-days <n>` sets the Activity window (default 30); `--no-activity`
  leaves the view out. `--refresh` ignores the activity cache.

## What the page shows

| View | Contents |
|---|---|
| Status | Lane tiles (queued, ready, in progress, in review, done, deferred), open PRs with their issues and preview URL, the next ready issues, deploys from the last 30 days, and a progress card per open epic. |
| Board | One board per milestone with tabs and a progress bar, or a single board when the repo has no milestones. Five lanes plus a deferred strip. Done shows the 8 most recent. |
| Issues and build order | A diagram, left to right, where each issue sits one column after its deepest blocker or parent. Solid arrows are `blocks` links, green once the blocker is done. Dashed lines run parent to child. Every box and row opens the issue. |
| Issue record | Description, design, acceptance, notes, close reason, comments, parent and children, blocked by, unblocks, related links, PRs, execution metadata and dates. |
| Check-ins | Grouped by day: issues opened and closed, PRs opened, merged or closed, and notes. Days more than 14 days before the latest are collapsed. |
| Activity | Every change beads recorded in the window, newest first, with who made it: `Claude`, `Claude · <agent type>`, or a person's name. Changes matched to Claude after the fact carry an *inferred* tag with their confidence. PRs opened and merged are included. |
| Done | Every closed issue, newest first. |

How the data maps:

- **Lanes.** Closed means done. `deferred` means deferred. An issue with an open
  PR is in review. `in_progress` means in progress. `blocked`, or any open
  `blocks` dependency, means queued. Everything else is ready.
- **PR links.** `external_ref: gh-<n>` first. Otherwise, a PR whose branch,
  title or body names the full id, or whose body names the short id in
  backticks.
- **Milestones.** Labels of the form `milestone:<name>`, with underscores read
  as spaces, ordered by each milestone's first issue.
- **Diagram scope.** On a project with 80 issues or fewer, every issue is drawn.
  On a larger one, only groups that still hold open work are drawn, plus
  unconnected open issues.
- **Deploys.** GitHub deployments from the last 30 days, the latest per
  environment. A deploy whose ref matches an open PR's branch appears on that
  PR as its preview.
- **People.** Owner and comment author show only the part before an `@`, since
  boards are often shared by link.
- **Who did it.** braynee's `beads-actor-sign` hook adds `--actor claude` (or
  `claude/<agent type>` inside a subagent) to every bd command Claude runs, so
  bd's audit events carry the real actor. A person running bd themselves is
  still signed with their git name. Changes bd makes on its own (git-hook
  imports, other hooks calling bd) are signed with the git name too.

## Signing the past: the attribution backfill

Before the signing hook, every change Claude made was recorded under the
owner's git name. `scripts/attribution-backfill.mjs` matches those events to
the bd commands in Claude Code's session transcripts and records each match in
bd's append-only provenance log, next to the history rather than in it. Dolt
history is never rewritten, and no session ids are written.

```bash
node "<skill dir>/scripts/attribution-backfill.mjs" <repo>            # dry run: prints what it would record
node "<skill dir>/scripts/attribution-backfill.mjs" <repo> --apply    # records it
```

- Transcripts default to the repo's own folder under `~/.claude/projects/`.
  Add `--transcripts <dir>` (repeatable) for folders the work also ran from: a
  moved checkout, or sessions started in another directory.
- Each match carries a confidence: 0.95 for a bd command running when the
  event happened, lower for weaker evidence (a nearby command, a script or git
  command that fires bd, an event stored in local time). Matches under
  `--min-confidence` (default 0.65) are counted and left out. Two actors in the
  same window is ambiguous and left out.
- Events older than the oldest surviving transcript stay as recorded.
- Re-running is safe: provenance records are idempotent.
- `--debug <id>` prints one issue's events next to the commands found for it;
  `--show-unmatched` samples the events nothing matched.

## Leaving a note in the check-ins

Check-ins are derived; there is no log file to maintain. To add a human line
("why we changed the plan", "waiting on the client"), comment on the issue it
concerns:

```bash
bd comments add <issue-id> "Deferred until the client confirms the budget."
```

The comment appears as a highlighted note on its day, and on the issue's record.
For a note that concerns the whole project, comment on the epic or the
tracking issue.

## Checks before publishing

- Open the generated file at 375px and at 1280px wide. The page itself must not
  scroll sideways; only the diagram and the done table scroll inside their own
  boxes.
- Try `#status`, `#board`, `#issues`, `#log`, `#activity`, `#done` and one `#issue-<id>`.
  An unknown hash falls back to Status.
- On the hub page, open `#overview`, one project view (`#p-<group>`) and the
  rebuilt board (`#b-<slug>`), and check the board loads in its frame.
