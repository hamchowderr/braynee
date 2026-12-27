#!/usr/bin/env node
// prd-new.mjs — Scaffold a new PRD with the canonical braynee schema.
// Usage: node prd-new.mjs "<Name>" [--folder <slug>] [--client <name>]

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Shared resolvers live at scripts/lib/.
// This script is at skills/prd/scripts/ → up 3 to plugin root.
const SCRIPTS_LIB = path.join(import.meta.dirname, '..', '..', '..', 'scripts', 'lib');
const { getProjectsDir, isProjectsDirConfigured } = require(path.join(SCRIPTS_LIB, 'projects-root.js'));
const { getVaultRoot } = require(path.join(SCRIPTS_LIB, 'vault-root.js'));

const args = process.argv.slice(2);
if (!args[0] || args[0].startsWith('--')) {
  console.error('Usage: prd-new.mjs "<Name>" [--folder <slug>] [--client <name>] [--folder-form]');
  console.error('  --folder-form   scaffold as a hub + section files under PRDs/<Name>/ (cp-s4uw)');
  process.exit(1);
}
const name = args[0];
const folderArg = args.indexOf('--folder');
const folder = folderArg !== -1 ? args[folderArg + 1] : name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const clientArg = args.indexOf('--client');
const client = clientArg !== -1 ? args[clientArg + 1] : null;
// cp-s4uw: folder form — a hub named after its folder plus sibling chapters,
// matching the layout PRDs are commonly split into by hand.
const folderForm = args.includes('--folder-form');

const VAULT = getVaultRoot();
const PRD_DIR = path.join(VAULT, '2. Areas', 'Product Manager', 'PRDs');
const today = new Date().toISOString().slice(0, 10);
const slug = name.replace(/[^A-Za-z0-9-]/g, '-');
// Folder form puts the hub at PRDs/<Name>/<Name>.md; the hub is always named
// after its folder, which is what lib/prd-paths.js resolves against.
const prdFolder = folderForm ? path.join(PRD_DIR, slug) : null;
const prdPath = folderForm
  ? path.join(prdFolder, `${slug}.md`)
  : path.join(PRD_DIR, `${slug}.md`);

// Check BOTH shapes: scaffolding a folder PRD next to an existing monolithic one
// of the same name would leave two documents that resolve to the same target.
for (const clash of [path.join(PRD_DIR, `${slug}.md`), path.join(PRD_DIR, slug)]) {
  if (fs.existsSync(clash)) {
    console.error(`PRD already exists: ${clash}`);
    if (!folderForm) console.error(`(to convert an existing PRD to folder form, use scripts/prd-split.mjs)`);
    process.exit(1);
  }
}

const fm = [
  '---',
  'type: prd',
  `name: ${name} PRD`,
  `project: "[[1. Projects/${name}]]"`,
  `folder: ${folder}`,
  'version: "1.0"',
  `created: ${today}`,
  `updated: ${today}`,
  'status: draft',
  'build_status: drafting',
  ...(client ? [`client: ${client}`] : []),
  'gap_review: ""',
  'approved_at: ""',
  'approved_hash: ""',
  'seeded: false',
  'seeded_at: ""',
  'seeded_count: 0',
  'tags:',
  '  - prd',
  '---',
].join('\n');

const body = `
# ${name} — Product Requirements Document
**One-sentence tagline goes here.**

One-paragraph elevator pitch. What is being built, for whom, and why now.

**Product Manager:** <Your Name> | <Your Business> | v1.0 | ${today}

**Project:** [[1. Projects/${name}]]

---

## Research

- **Verdict:** <build it, add it to something we have, or drop it, and why>

| Question | What we found | Decision | Source |
|---|---|---|---|
| | | | |

## Look

- **Picked:** <link to the mockup the owner chose, or "no screens">

---

## MVP Definition

> Lock these three before writing Acceptance Criteria. PRDs without this section are not seedable.

### Auth

<approach (Better Auth / Supabase Auth / none), SSO needs, org/team support>

### Freemium

<free tier limits, paid tier pricing, usage gates, signup-to-paywall path>

### Core Features (3–5)

1. ...
2. ...
3. ...

---

## Triple-Purpose Asset

- **Client / Revenue:** …
- **Consulting Template:** …
- **PM Portfolio Piece:** …

---

## North Star Metric

⭐ **<metric>** — why this metric captures the value chain.

### Activation Moment

The first time a user experiences the core value.

### Launch OKRs (First 30 Days)

| Objective | Key Result | Target |
|---|---|---|
| | | |

---

## Lean Canvas

| Block | Detail |
|---|---|
| Problem | |
| Customer Segments | |
| Unique Value Proposition | |
| Solution | |
| Channels | |
| Revenue Streams | |
| Cost Structure | |
| Key Metrics | |
| Unfair Advantage | |

---

## Personas / Jobs-To-Be-Done

### Primary persona

### Secondary persona

---

## ICP Test

> One block per customer who will try the app before the owner reviews it.

### <customer name or role>

- **Who:** <business, size, role>
- **Job:** <what they came to get done, in their words>
- **Knows:** <what they already understand, and what they do not>
- **Device:** <phone or computer>
- **Done when:** <the result they can see>

---

## User Journeys

### Happy path

### Edge cases

---

## Scope

### In scope

### Out of scope (V1)

### Future (V2+)

---

## Architecture

- **Stack:** …
- **Key components:** …
- **Integrations:** …

---

## Milestones

- **MVP** — …
- **v1.1** — …
- **v2** — …

---

## Acceptance Criteria

### Milestone: First Feature

- [ ] **[P0] First criterion** — what must be true / observable for this to count as done

### Milestone: MVP

- [ ] **[P1] Second criterion** — …
- [ ] **[P2] Third criterion** — …

### Milestone: v1.1

- [ ] **[P1] First criterion** — …

---

## Risks & Open Questions

- **Risk:** …
- **Open question:** …

---

## Appendix / Links

- [[1. Projects/${name}]]
`;

if (folderForm) {
  // Split the scaffold the same way prd-split.mjs does, so the two paths to a
  // folder PRD (scaffold new / split existing) produce the same shape. The hub
  // keeps the spine braynee's own tooling reads — MVP Definition, Acceptance
  // Criteria, Risks — and each long-form chapter becomes a linked sibling.
  const SPLIT_OUT = [
    'Triple-Purpose Asset', 'Lean Canvas', 'Personas / Jobs-To-Be-Done',
    'User Journeys', 'Scope', 'Architecture', 'Milestones',
  ];
  const parts = body.split(/\n(?=## )/);
  const kept = [];
  const written = [];
  fs.mkdirSync(prdFolder, { recursive: true });

  for (const part of parts) {
    const m = part.match(/^##\s+(.+?)\s*$/m);
    const title = m ? m[1].trim() : null;
    if (!title || !SPLIT_OUT.includes(title)) { kept.push(part); continue; }
    const fileName = title.replace(/[\\/:*?"<>|]/g, '-');
    const file = path.join(prdFolder, `${fileName}.md`);
    // Section files carry no PRD frontmatter — exactly one hub per folder is
    // what makes lib/prd-paths.js able to identify the hub unambiguously.
    fs.writeFileSync(file, `# ${title}\n` + part.replace(/^##\s+.+?\s*$/m, '').replace(/^\n+/, '\n'), 'utf-8');
    written.push(file);
    const rel = path.relative(VAULT, file).replace(/\\/g, '/').replace(/\.md$/, '');
    kept.push(`## ${title}\n\n> See [[${rel}|${fileName}]]\n`);
  }

  fs.writeFileSync(prdPath, fm + '\n' + kept.join('\n'), 'utf-8');
  console.log(`Created folder PRD: ${prdFolder}${path.sep}`);
  console.log(`  hub:      ${path.basename(prdPath)}`);
  for (const f of written) console.log(`  section:  ${path.basename(f)}`);
} else {
  fs.mkdirSync(PRD_DIR, { recursive: true });
  fs.writeFileSync(prdPath, fm + '\n' + body, 'utf-8');
  console.log(`Created: ${prdPath}`);
}
const projectsRoot = getProjectsDir();
console.log(`Folder join key: ${folder} → ${path.join(projectsRoot, folder)}/`);
if (!isProjectsDirConfigured()) {
  console.log(`(projects root defaults to ~/code — set BRAYNEE_PROJECTS_DIR if your repos live elsewhere)`);
}
console.log(`Next: fill in the sections, get a gap review, then ask the owner to approve it (prd-approve.mjs "${slug}"). Issues are created only after that.`);
