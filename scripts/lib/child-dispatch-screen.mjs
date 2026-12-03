export const MAX_ASSIGNMENT_BYTES = 65_536;
export const REDACTION_MARKER = '[REDACTED]';
const PROVIDER = /\b(?:gh[pousr]_[A-Za-z0-9]+|github_pat_\w+|sk-ant-[\w-]+|sk-[A-Za-z0-9][\w-]*)/g;
const NAMED = /^(?:[\w-]*[_-])?(?:password|passwd|secret|token|key|api[_-]?key|access[_-]?token|client[_-]?secret)$/i;
// Merge evidence's legacy fallback also flags suffixes of ordinary words, such as monkey=.
const LEGACY_NAME_SUFFIX = /(?:token|secret|password|key)$/i;
const SPACE = /\s/;
const WORD = /[\w-]/;
const QUOTE = /["']/;
const PEM = /-----(BEGIN|END) ((?:(?!-----)[A-Z0-9-]+ )*PRIVATE KEY)(-*)/g;

/** @typedef {{ start: number, end: number }} Span */

const isSpaceOrEnd = (character) => character === undefined || SPACE.test(character);
const isQuote = (character) => character !== undefined && QUOTE.test(character);

function matchAt(pattern, text, start) {
  pattern.lastIndex = start;
  return pattern.exec(text)?.[0] ?? '';
}

// The width of the leading blanks on the line that holds this offset.
function indentAt(text, offset) {
  return matchAt(/[ \t]*/y, text, text.lastIndexOf('\n', offset - 1) + 1).length;
}

// Whether the next line holding text is indented at least this deep.
function continuesAt(text, lineStart, depth) {
  const next = /(?:[ \t]*\r?\n)*([ \t]*)\S/y;
  next.lastIndex = lineStart;
  return (next.exec(text)?.[1].length ?? -1) >= depth;
}

function collectPem(text, add) {
  const values = new Set();
  /** @type {(Span & { name: string }) | null} */
  let begin = null;
  for (const match of text.matchAll(PEM)) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[3] !== '-----' || !(/^(?:\r?\n|$)/.test(text.slice(end, end + 2))) ||
        (start > 0 && text[start - 1] !== '\n')) return null;
    if (match[1] === 'BEGIN') {
      if (begin) return null;
      begin = { start, end, name: match[2] };
      continue;
    }
    if (!begin || begin.name !== match[2]) return null;
    const body = /^\r?\n([A-Za-z0-9+/]+(?:\r?\n[A-Za-z0-9+/]+)*={0,2})\r?\n$/.exec(text.slice(begin.end, start))?.[1];
    if (!body) return null;
    const joined = body.replace(/\r?\n/g, '');
    if (joined.length % 4 !== 0) return null;
    values.add(body);
    values.add(joined);
    add(begin.start, end);
    begin = null;
  }
  return begin === null ? values : null;
}

function collectUris(text, add, uncertain) {
  /** @type {Span[]} */
  const queries = [];
  let previousUriEnd = 0;
  for (const match of text.matchAll(/(?<![A-Za-z0-9+.-])[A-Za-z0-9+.-]+:\/\//g)) {
    const start = match.index + match[0].length;
    // The legacy hint extends as far as the first slash or whitespace, including a malformed authority.
    const legacy = matchAt(/[^\s/]+/y, text, start);
    const hintAt = legacy.indexOf('@');
    const authority = matchAt(/[^\s/?#"'<>(){}\\]+/y, text, start);
    const at = authority.indexOf('@');
    const host = at < 0 ? authority : authority.slice(at + 1);
    const hostIsClear = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[A-Fa-f0-9:.]+\])(?::\d+)?$/.test(host);
    const schemeIsClear = /^[A-Za-z]/.test(match[0]) && text[match.index - 1] !== '\\';
    if (hintAt >= 0 && /[A-Za-z]/.test(match[0])) {
      const userInfo = authority.slice(0, at);
      if (hintAt !== at || at <= 0 || !schemeIsClear || !hostIsClear ||
          !(userInfo === REDACTION_MARKER || /^(?:[A-Za-z0-9._~!$&()*+,;=:-]|%[0-9A-Fa-f]{2})+$/.test(userInfo))) {
        uncertain(start, start + hintAt + 1);
      } else {
        add(start, start + at);
        const colon = userInfo.indexOf(':');
        if (colon >= 0 && colon + 1 < at) add(start + colon + 1, start + at);
      }
    }
    if (!schemeIsClear || !hostIsClear || start < previousUriEnd) continue;
    const authorityEnd = start + authority.length;
    const tail = matchAt(/[^\s"'<>\\(){}]*/y, text, authorityEnd);
    previousUriEnd = authorityEnd + tail.length;
    const question = tail.indexOf('?');
    const fragment = tail.indexOf('#');
    if (question >= 0 && (fragment < 0 || question < fragment)) {
      queries.push({ start: authorityEnd + question + 1, end: fragment < 0 ? previousUriEnd : authorityEnd + fragment });
    }
  }
  return queries;
}

function collectNamed(text, queries, add, uncertain) {
  let queryIndex = 0;
  for (const match of text.matchAll(/[:=]/g)) {
    const separator = match.index;
    const legacyName = match[0] === '=' && !isSpaceOrEnd(text[separator + 1]) && text[separator + 1] !== '&' &&
      LEGACY_NAME_SUFFIX.test(text.slice(Math.max(0, separator - 8), separator));
    let nameEnd = separator;
    while (nameEnd > 0 && SPACE.test(text[nameEnd - 1])) nameEnd -= 1;
    const nameQuote = isQuote(text[nameEnd - 1]) ? text[--nameEnd] : undefined;
    let nameStart = nameEnd;
    while (nameStart > 0 && WORD.test(text[nameStart - 1])) nameStart -= 1;
    const named = NAMED.test(text.slice(nameStart, nameEnd));
    if (!named && !legacyName) continue;

    let start = separator + 1 + matchAt(/[ \t]*/y, text, separator + 1).length;
    const quotedStart = start + matchAt(/\s*/y, text, start).length;
    const isQuoted = isQuote(text[quotedStart]);
    // A plain value runs on through following lines indented deeper than its name, or as deep as a value that begins
    // on its own line.
    let continuation = nameStart - text.lastIndexOf('\n', nameStart - 1);
    if (!isQuoted && isSpaceOrEnd(text[start])) {
      // A block mapping carries its value on a following line indented deeper than its name. A comment line above
      // that value leaves its extent unsure, so the scan stops at the comment.
      const valueStart = quotedStart + matchAt(/(?:#[^\r\n]*\s*)*/y, text, quotedStart).length;
      const depth = indentAt(text, nameStart);
      if (![quotedStart, valueStart].some((offset) => offset < text.length && indentAt(text, offset) > depth)) continue;
      start = quotedStart;
      continuation = Math.min(continuation, indentAt(text, start));
    }
    if (!named || (nameQuote !== undefined && nameQuote !== text[nameStart - 1]) ||
        (nameQuote === undefined && isQuote(text[nameStart - 1]))) {
      uncertain(start, start + 1);
      continue;
    }
    while (queries[queryIndex]?.end <= nameStart) queryIndex += 1;
    const query = queries[queryIndex];
    const inQuery = query && nameStart >= query.start && nameStart < query.end &&
      (nameStart === query.start || text[nameStart - 1] === '&');
    if (isQuoted && !inQuery) {
      const quoted = matchAt(/"[^"\\\r\n]*"|'[^'\\\r\n]*'/y, text, quotedStart);
      const following = text[quotedStart + quoted.length];
      if (!quoted || !(isSpaceOrEnd(following) || /[,;})\]&]/.test(following))) {
        uncertain(quotedStart, quotedStart + 1);
      } else if (quoted.length > 2) {
        add(quotedStart + 1, quotedStart + quoted.length - 1);
      }
      continue;
    }

    const value = text.startsWith(REDACTION_MARKER, start) ? REDACTION_MARKER : matchAt(/[\w.~+/-]+=*/y, text, start);
    const end = start + value.length;
    // A URI scanner stop can fall inside raw credential text.
    const completeQueryValue = inQuery && end <= query.end &&
      (isSpaceOrEnd(text[end]) || (end < query.end && text[end] === '&'));
    const beforeLineEnd = /[ \t]*(?:\r?\n|$)/y;
    beforeLineEnd.lastIndex = end;
    const complete = inQuery ? completeQueryValue
      : beforeLineEnd.test(text) && !continuesAt(text, beforeLineEnd.lastIndex, continuation);
    if (value && complete) {
      add(start, end);
    } else {
      uncertain(start, Math.max(start + 1, end));
    }
  }
}

function collectSpans(text) {
  /** @type {Span[]} */
  const spans = [];
  /** @type {Span[]} */
  const unresolved = [];
  const uncertain = (start, end) => unresolved.push({ start, end });
  const add = (start, end) => {
    const value = text.slice(start, end);
    if (value === REDACTION_MARKER) return;
    if (value.includes(REDACTION_MARKER)) uncertain(start, end);
    else spans.push({ start, end });
  };
  const pemValues = collectPem(text, add);
  if (!pemValues) return null;
  collectNamed(text, collectUris(text, add, uncertain), add, uncertain);
  for (const match of text.matchAll(PROVIDER)) {
    const start = match.index;
    const end = start + match[0].length;
    if (standalone(text, start, end)) add(start, end);
    else uncertain(start, end);
  }
  for (const match of text.matchAll(/\bbearer\s+(?=\S)/gi)) {
    const start = match.index + match[0].length;
    const value = text.startsWith(REDACTION_MARKER, start) ? REDACTION_MARKER : matchAt(/[A-Za-z0-9._~+/-]+=*/y, text, start);
    const end = start + value.length;
    if (value && isSpaceOrEnd(text[end]) && text[match.index - 1] !== '\\') add(start, end);
    else uncertain(start, Math.max(start + 1, end));
  }
  return { spans, unresolved, pemValues };
}

function standalone(text, start, end) {
  return (start === 0 || /[\s([{"'=,:?&]/.test(text[start - 1])) &&
    (isSpaceOrEnd(text[end]) || /^[,;.!?)}\]](?:\s|$)/.test(text.slice(end, end + 2)) ||
      (isQuote(text[end]) && text[end] === text[start - 1]));
}

function nonOverlapping(spans) {
  /** @type {Span[]} */
  const outer = [];
  for (const span of spans.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const previous = outer.at(-1);
    if (!previous || span.start >= previous.end) outer.push(span);
    else if (span.end > previous.end) return null;
  }
  return outer;
}

const isCovered = (span, outer) => outer && span.start >= outer.start && span.end <= outer.end;

function allResolved(unresolved, outer) {
  let index = 0;
  for (const span of unresolved.sort((a, b) => a.start - b.start)) {
    while (outer[index]?.end <= span.start) index += 1;
    if (!isCovered(span, outer[index])) return false;
  }
  return true;
}

function* knownValues(text, spans, pemValues) {
  for (const span of spans) yield text.slice(span.start, span.end);
  yield* pemValues;
}

function repeatedSpans(text, values, outer) {
  /** @type {Span[]} */
  const repeats = [];
  // Bound both failed searches and overlapping occurrences.
  let remaining = 16 * MAX_ASSIGNMENT_BYTES;
  for (const value of values) {
    let covered = 0;
    for (let offset = 0; offset <= text.length;) {
      const start = text.indexOf(value, offset);
      const end = start + value.length;
      remaining -= (start < 0 ? text.length : end) - offset;
      if (remaining < 0) return null;
      if (start < 0) break;
      while (outer[covered]?.end <= start) covered += 1;
      const markerStart = Math.max(0, end - REDACTION_MARKER.length);
      const marker = text.slice(markerStart, start + REDACTION_MARKER.length).indexOf(REDACTION_MARKER);
      const withinMarker = marker >= 0 && markerStart + marker <= start;
      if (!withinMarker && !isCovered({ start, end }, outer[covered])) {
        if (!standalone(text, start, end)) return null;
        repeats.push({ start, end });
      }
      offset = start + 1;
    }
  }
  return repeats;
}

/**
 * Classify the whole assignment before storage to prevent credential persistence.
 * @param {unknown} text
 * @returns {{kind: 'exact' | 'redacted', text: string} | {kind: 'skipped', reason: 'invalid' | 'oversize' | 'secret'}}
 */
export function assignmentDisposition(text) {
  if (typeof text !== 'string' || !text.isWellFormed()) return { kind: 'skipped', reason: 'invalid' };
  if (Buffer.byteLength(text, 'utf8') > MAX_ASSIGNMENT_BYTES) return { kind: 'skipped', reason: 'oversize' };
  const skipped = /** @type {const} */ ({ kind: 'skipped', reason: 'secret' });
  const detected = collectSpans(text);
  if (!detected) return skipped;
  const { spans, unresolved, pemValues } = detected;
  const outer = nonOverlapping(spans);
  if (!outer || !allResolved(unresolved, outer)) return skipped;
  if (outer.length === 0) return { kind: 'exact', text };

  const repeats = repeatedSpans(text, knownValues(text, spans, pemValues), outer);
  if (!repeats) return skipped;
  const replacements = nonOverlapping([...outer, ...repeats]);
  if (!replacements) return skipped;
  const parts = [];
  let cursor = 0;
  for (const { start, end } of replacements) {
    parts.push(text.slice(cursor, start), REDACTION_MARKER);
    cursor = end;
  }
  parts.push(text.slice(cursor));
  const safeText = parts.join('');
  if (Buffer.byteLength(safeText, 'utf8') > MAX_ASSIGNMENT_BYTES) return { kind: 'skipped', reason: 'oversize' };
  const replay = collectSpans(safeText);
  if (!replay || replay.spans.length || replay.unresolved.length) return skipped;
  return { kind: 'redacted', text: safeText };
}
