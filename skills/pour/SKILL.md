---
name: pour
description: >
  Pour a beads workflow formula — turn a recipe into a linked, gated
  molecule of beads issues with one command. Walks the user through
  picking a formula (project, engagement, autonomous-ship, check-in) and supplying
  its vars, then runs `bd mol pour`. Use when the user says "pour",
  "start a project", "new client engagement", "check in on the issues",
  "kick off X", "spin up a workflow", or "/braynee:pour".
argument-hint: "[project | engagement | autonomous-ship | check-in] (or no args to pick from a menu)"
allowed-tools: Bash(bd:*)
---

# Pour — beads workflow formula launcher

Formulas are recipes for multi-step work. `bd mol pour <formula>` creates
the whole molecule of linked, gated beads issues in one shot — no manual
`bd create` / `bd dep add` sequence.

This skill is the friendly menu in front of that command. It picks the
formula, collects the vars via AskUserQuestion, dry-runs first to confirm,
then pours for real.

## Available formulas (canonical)

Always re-list with `bd formula list` before showing the user — formulas
can be added or removed.

| Formula | Use when |
|---|---|
| **project** | A new product with an approved PRD. 9 steps: setup → issues → check → first feature → try it as the customer → the rest → safe to launch → check it live → close out. The owner opens three gates: before the first feature, before the rest, and after putting it live. |
| **engagement** | Paid client work that needs the client's agreement, accounts and sign-off. 9 steps: read everything they sent → discovery call → their accounts → scope → build → check against their words → their feedback → check it live → hand over. The owner opens four gates: the call was held, the scope was agreed in writing, feedback came in, and it is signed off and live. |
| **autonomous-ship** | One piece of work of any size that an agent takes from start to PR without checking in. 6 steps: scope → checks exist → build → PR with a preview → checks pass → check it live. It stops at the PR; the owner merges and puts it live. |
| **icp-test** | Repeat the customer test on a preview. Temporary: run it with `bd mol wisp`, never pour. |
| **check-in** | The issue list has fallen behind the code. 5 steps: check every open or claimed issue against the code → close what is proven done and note what is left → list open PRs, branches and folders → link what comes first → tell the owner. Temporary: run it with `bd mol wisp`, never pour. |

## Workflow

### 1. Pick a formula
- If the user passed an argument (`/braynee:pour engagement`), use that.
- Otherwise call `bd formula list` to show the live list, then use
  AskUserQuestion to ask which one.

### 2. Show what it does, then collect vars
- Run `bd formula show <name>` so the user can see the steps and vars
  before they commit.
- Use AskUserQuestion to collect each required var. Mark optional vars as
  such — let the user skip them.

**Required vars per formula** (verify with `bd formula show` — this is a
quick reference, the formula files are authoritative):

| Formula | Required | Optional |
|---|---|---|
| project | `prd` (the PRD file name, without `.md`) | — |
| engagement | `client`, `deliverable` | `reference`, `request` |
| autonomous-ship | `name`, `repo`, `branch`, `deploy_target` | `ci_workflow`, `gate_cmd`, `secret_source` |
| icp-test | `prd`, `preview` | — |
| check-in | `project` | — |

### 3. Dry-run first
ALWAYS dry-run before pouring for real:

```bash
bd mol pour <formula> --var key="value" ... --dry-run
```

Show the list of issues that would be created. Ask the user to confirm
before re-running without `--dry-run`.

### 4. Pour for real
On confirmation, drop `--dry-run`:

```bash
bd mol pour <formula> --var key="value" ...
```

Report the molecule ID and the IDs of the newly-ready issues. Suggest the
user run `bd ready` to see what's actionable now.

## After pouring

The molecule's issues are real beads issues — they work with everything
beads already does:
- `bd ready` shows unblocked issues (only the first step + any non-gated
  parallel steps will appear).
- `bd update <id> --claim` claims one to work on. braynee's claim gate runs
  `bd lint` first; every shipped formula step carries a `## Acceptance
  Criteria` heading in its description, so poured steps claim cleanly. A
  custom formula needs the same heading in each step's `description` — bd
  drops `acceptance`/`design` step keys at pour.
- Human gates need `bd gate resolve <id>` when the human checkpoint
  (discovery call held, client signed off, etc.) is done.
- Timer / `gh:run` gates auto-advance via the braynee `beads-gate-check`
  Stop hook — no manual polling.

## Gates in a custom formula

- Write the gate as `[steps.gate]` directly under the `[[steps]]` block it
  guards. `[steps.<id>.gate]` is silently dropped: cook exits 0 and no gate
  exists. Check with `bd gate list` after a real `bd mol pour`, not
  `--dry-run`. A malformed `timeout` duration is dropped the same way.
- `gh:run` (CI): pour with an empty or non-numeric `await_id` (a workflow
  filename such as `"ci.yml"` works as a hint). Run `bd gate discover` from
  the repo, on the branch, soon after `git push`; it matches runs from the
  last 30 minutes by commit, branch and time.
- `gh:pr` (merge): `await_id` must be the PR number, so create the gate after
  the PR exists:
  `bd gate create --type=gh:pr --blocks <id> --await-id <n>`. With an empty
  `await_id` it never resolves and reports nothing.
- `bd gate check` resolves both through an authenticated `gh`.

## Var quoting reminders

PowerShell and bash both expand differently. The pattern that works
everywhere:

```bash
bd mol pour engagement \
  --var client="Acme Co" \
  --var deliverable="Mastra RAG agent over their docs"
```

If a var value contains a quote, switch the outer quoting style or
escape with `\"`. Watch for stray semicolons in step descriptions —
beads will accept them but they look weird in `bd show <id>`.

## When NOT to use this skill

- If the user is working a single discrete task, `bd create` directly is
  lighter than pouring a whole molecule.
- If the formula concept doesn't fit — they want a one-off issue, not a
  recipe — don't force a formula.

Formulas are for **recurring shapes of work**. Use them when you'd
otherwise be typing the same `bd create` sequence for the third time.
