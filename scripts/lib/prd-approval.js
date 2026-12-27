'use strict';
// prd-approval — pure logic for "the owner approved THIS version of the PRD".
//
// Approval is stored in the hub's frontmatter as approved_at + approved_hash.
// The hash covers the PRD text (hub body + section files), never the
// frontmatter, so status/seeded bookkeeping does not void an approval while any
// change to the content does.

const crypto = require('node:crypto');

function stripFrontmatter(md) {
  return String(md).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
}

// Trailing spaces and blank-line runs are editor noise, not a content change.
function normalize(text) {
  return stripFrontmatter(text).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

function contentHash(text) {
  return crypto.createHash('sha256').update(normalize(text)).digest('hex').slice(0, 16);
}

// { ok, reason } — reason is null when the PRD is approved as it stands.
function approvalState(fm, text) {
  const recorded = String((fm && fm.approved_hash) || '').trim();
  if (!recorded) return { ok: false, reason: 'not-approved' };
  if (recorded !== contentHash(text)) return { ok: false, reason: 'changed-since-approval' };
  return { ok: true, reason: null };
}

// Customers named under "## ICP Test": a `### <name>` block with every field
// filled. An incomplete block is returned in `incomplete`, never counted.
const ICP_FIELDS = ['Who', 'Job', 'Knows', 'Device', 'Done when'];
function icpProfiles(text) {
  const m = stripFrontmatter(text).match(/^##\s+ICP Test\s*\n([\s\S]*?)(?=\n##\s+(?!#)|$(?![\s\S]))/m);
  const ready = [];
  const incomplete = [];
  if (!m) return { ready, incomplete };
  for (const part of m[1].split(/^###\s+/m).slice(1)) {
    const name = part.split('\n')[0].trim();
    const lacking = ICP_FIELDS.filter((f) => {
      const v = (part.match(new RegExp(`^-\\s+\\*\\*${f}:\\*\\*[ \\t]*(.*)$`, 'm')) || [])[1];
      return !v || !v.trim() || /^(<.*>|…|\.\.\.)$/.test(v.trim());
    });
    if (!name || /^</.test(name) || lacking.length) incomplete.push({ name, lacking });
    else ready.push(name);
  }
  return { ready, incomplete };
}

function section(text, name) {
  const parts = stripFrontmatter(text).split(/^##[ \t]+/m).slice(1);
  const hit = parts.find((p) => p.split('\n')[0].trim() === name);
  return hit ? hit.slice(hit.indexOf('\n') + 1) : '';
}
const field = (block, name) => {
  const v = (block.match(new RegExp(`^-\\s+\\*\\*${name}:\\*\\*[ \\t]*(.*)$`, 'm')) || [])[1] || '';
  return /^<.*>$/.test(v.trim()) ? '' : v.trim();
};

// Research and look, settled before the owner approves. Returns the problems.
function planningGaps(text) {
  const research = section(text, 'Research');
  const verdict = field(research, 'Verdict');
  const out = [];
  if (!verdict) out.push('Research: no verdict (build it, add it to something we have, or drop it)');
  else if (/^drop/i.test(verdict)) out.push('Research: the verdict is to drop it');
  if (!/https?:\/\/\S|\[\[[^\]]+\]\]/.test(research)) out.push('Research: no source linked');
  if (!field(section(text, 'Look'), 'Picked')) out.push('Look: no mockup picked (or "no screens")');
  return out;
}

module.exports = { planningGaps, icpProfiles, stripFrontmatter, normalize, contentHash, approvalState };
