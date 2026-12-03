// doc-lint-links.mjs — pure detection logic for dead relative Markdown links and for
// #anchor fragments that name no heading below the title of their Markdown target.
//
// The sibling backtick path-ref scan (scripts/lib/doc-lint.mjs) only sees
// `docs/X.md`; a `[text](../docs/X.md)` link carries no backticks, so a moved
// or deleted target stays silently linked. Resolution is relative to the
// CONTAINING file, which is why this scan needs its own module rather than
// another rule inside extractPathRefs. Pure by design: node:path only, no fs —
// existence and the target's text stay injectable, exactly like checkPathRefs's
// existsFn.

import path from 'node:path';

// Targets that are not repo paths: any URI scheme (http, mailto, tel, ftp…) or
// a pure in-page anchor. The scheme charset deliberately excludes the dot RFC
// 3986 permits: no real scheme uses one, and allowing it would read
// `GUIDE.md:42` as a scheme and silently skip that path-with-line target.
const EXTERNAL_RE = /^[a-z][a-z0-9+-]*:/i;

// Inline links and image links: [text](target) / ![alt](target). The target
// runs to the first whitespace or paren, so a `(path "Title")` title suffix
// falls away with it.
// Boundary: the paren-free charset means a balanced-paren destination
// (`docs/a(b).md`) is out of contract — no repo path contains parens, and the
// angle-bracket form is the supported escape for an unusual path.
const LINK_RE = /!?\[[^\]]*\]\(\s*([^()\s]+)/g;

// Reference-style definition line: `[label]: target "Title"`. Only the
// definition carries a target; the `[text][label]` use site names a label.
const REF_DEF_RE = /^ {0,3}\[[^\]]+\]:\s+(\S+)/;

// Markdown text → [{target, line}] (1-indexed, plus anchor when the link carries a
// non-empty #fragment, raw and undecoded) for every inline or
// reference-definition link target that could name a repo path. Deliberately
// scans INSIDE fenced code blocks, same rationale as doc-lint.mjs's path-ref
// scan: a fenced reference to a repo file is load-bearing prose and its rot is
// exactly what this scan catches.
export function extractMarkdownLinks(markdownText) {
  const links = [];
  const lines = markdownText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raws = [];
    let m;
    LINK_RE.lastIndex = 0;
    while ((m = LINK_RE.exec(lines[i]))) raws.push(m[1]);
    const def = REF_DEF_RE.exec(lines[i]);
    if (def) raws.push(def[1]);
    for (const raw of raws) {
      // `<docs/guide.md>` is CommonMark's angle-bracket destination form; the
      // brackets are delimiters, not part of the path.
      const unwrapped = raw.replace(/^<(.*)>$/, '$1');
      // `//cdn.example.com/x.md` is protocol-relative, so scheme-less but still
      // not a repo path.
      if (EXTERNAL_RE.test(unwrapped) || unwrapped.startsWith('//') || unwrapped.startsWith('#')) continue;
      const hash = unwrapped.indexOf('#');
      const anchor = hash === -1 ? '' : unwrapped.slice(hash + 1);
      let target = hash === -1 ? unwrapped : unwrapped.slice(0, hash); // strip a trailing #anchor fragment
      target = target.replace(/:\d+$/, ''); // strip a trailing :NNN line suffix
      if (!target) continue;
      links.push(anchor ? { target, line: i + 1, anchor } : { target, line: i + 1 });
    }
  }
  return links;
}

// A link target resolved against its CONTAINING file's directory (both
// repo-relative, posix), or null when the resolution escapes the repo root —
// an escaping link can never name a repo file, so it is dead by construction.
export function resolveLinkTarget(containingRel, target) {
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(containingRel), target));
  if (resolved === '..' || resolved.startsWith('../')) return null;
  return resolved;
}

// ATX heading of level 2 to 6 (H1 is the page title and gives no anchor): up to
// three leading spaces, the text, an optional closing run of #.
const HEADING_RE = /^ {0,3}#{2,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const EXPLICIT_ID_RE = /\s*\{#([^}\s]+)\}$/;

// github-slugger, as Docusaurus uses it: lowercase, drop every character that is
// not a letter, mark, number, connector punctuation, space or hyphen, then each
// space becomes a hyphen.
function slug(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
}

// Markdown text → Set of the anchors its level-2-to-6 headings give, outside
// fenced code blocks (CommonMark: a backtick opener's info string holds no backtick,
// a closer is a marker-only line). A trailing {#id} is the anchor; otherwise the
// heading text, inline links reduced to their link text, is slugged, and a repeat
// takes the next free -N as github-slugger does. Known limit: setext (underlined)
// headings, HTML headings and headings inside HTML comments are not read; the
// documentation build's broken-anchor check stays the boundary.
function headingAnchors(markdownText) {
  const anchors = new Set();
  const occurrences = new Map();
  /** @type {string | null} */
  let fence = null;
  for (const line of markdownText.replace(/\r\n?/g, '\n').split('\n')) {
    if (fence) {
      const close = FENCE_CLOSE_RE.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = FENCE_OPEN_RE.exec(line);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = open[1];
      continue;
    }
    const h = HEADING_RE.exec(line);
    if (!h) continue;
    const explicit = EXPLICIT_ID_RE.exec(h[1]);
    if (explicit) {
      anchors.add(explicit[1]);
      continue;
    }
    const base = slug(h[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
    let candidate = base;
    while (occurrences.has(candidate)) {
      occurrences.set(base, occurrences.get(base) + 1);
      candidate = `${base}-${occurrences.get(base)}`;
    }
    occurrences.set(candidate, 0);
    anchors.add(candidate);
  }
  return anchors;
}

// A fragment names a heading anchor raw or percent-decoded, as Docusaurus accepts it;
// one that fails to decode is compared raw only.
function anchorFound(anchors, fragment) {
  if (anchors.has(fragment)) return true;
  try {
    return anchors.has(decodeURIComponent(fragment));
  } catch {
    return false;
  }
}

// containingRel + its text → the findings: [{target, resolved, line}] for a dead
// link, [{target, resolved, line, anchor}] for a live link to a Markdown file whose
// headings lack the anchor. existsFn and readFn stay injectable so this module
// never touches the filesystem; readFn returns the target's text, or null when it
// is unavailable, which skips the anchor check. Findings keep the raw anchor; each
// target's headings are read once per call.
export function checkMarkdownLinks(containingRel, markdownText, existsFn, readFn) {
  const found = [];
  const anchorsByTarget = new Map();
  for (const { target, line, anchor } of extractMarkdownLinks(markdownText)) {
    const resolved = resolveLinkTarget(containingRel, target);
    if (resolved === null || !existsFn(resolved)) {
      found.push({ target, resolved, line });
      continue;
    }
    if (!anchor || !resolved.endsWith('.md')) continue;
    if (!anchorsByTarget.has(resolved)) {
      const text = readFn(resolved);
      anchorsByTarget.set(resolved, typeof text === 'string' ? headingAnchors(text) : null);
    }
    const anchors = anchorsByTarget.get(resolved);
    if (anchors && !anchorFound(anchors, anchor)) found.push({ target, resolved, line, anchor });
  }
  return found;
}
