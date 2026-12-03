// cleanup-retry.mjs — closeout's deferred cleanup list, and the retry of each open Cleanup pending record the cleanup
// helper wrote with --record. A record is acted on only when its card is closed, it is well formed, its author and
// last editor are the account gh is signed in as, and it names this host and this repository; each of its scratch and outer folder targets reaches
// the helper only while its device and inode still match the record. Comment text is untrusted: nothing here prints
// it, and a held line carries only what the helper printed.
import { lstatSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { cleanupJob, jobSeams, parseCleanupArgs } from './closeout-cleanup.mjs';
import { ghExec, readGitHubLogin } from './gh-exec.mjs';
import { trackerOf } from './tracker.mjs';

const RESOLVED_HEADING = /^(?:\*\*cleanup resolved\*\*|#{1,6} cleanup resolved)$/i;
const PENDING_HEADING = '**Cleanup pending**';
const BLOCK_VERSION = 'cleanup record v1';
const DISCOVERY_PHRASE = /cleanup(\s+)pending/gi;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (value) => Number.isSafeInteger(value) && value > 0;
const resolved = (comment) => RESOLVED_HEADING.test(comment.body.trimStart().split(/[\r\n]/)[0].trimEnd());
const isRecord = (comment) => !resolved(comment) && /cleanup\s+pending/i.test(comment.body);
const answered = (record, comments) => comments.some((answer) => (
  resolved(answer) && answer.id > record.id && new RegExp(`issuecomment-${record.id}(?!\\d)`).test(answer.body)
));
const openRecords = (comments) => comments.filter((comment) => isRecord(comment) && !answered(comment, comments));
const isSettled = (comments) => comments.some(resolved) && openRecords(comments).length === 0;

function parseSearch(text) {
  const pages = JSON.parse(text);
  const valid = Array.isArray(pages) && pages.length > 0 && pages.every((page) => (
    isObject(page) && typeof page.incomplete_results === 'boolean' && Number.isSafeInteger(page.total_count) && page.total_count >= 0
    && Array.isArray(page.items) && page.items.every((item) => item !== null && typeof item === 'object' && isId(item.number))
  ));
  if (!valid) throw new Error('the search reply is not a list of search pages');
  return {
    incompleteResults: pages.some((page) => page.incomplete_results),
    total: pages[0].total_count,
    hits: [...new Set(pages.flatMap((page) => page.items.map((item) => item.number)))].sort((a, b) => a - b),
    closed: new Set(pages.flatMap((page) => page.items.filter((item) => item.state === 'closed').map((item) => item.number))),
  };
}

function parseComments(text) {
  const pages = JSON.parse(text);
  const valid = Array.isArray(pages) && pages.every((page) => Array.isArray(page) && page.every((comment) => (
    comment !== null && typeof comment === 'object' && isId(comment.id) && typeof comment.body === 'string'
  )));
  if (!valid) throw new Error('the comments reply is not a list of comment pages');
  return pages.flat();
}

// The deferred cleanup list from closeout's Deferred cleanup section, which owns the rule: its discovery search,
// then every hit's comments. A hit is settled only when a comment is headed Cleanup resolved and every other
// comment carrying the phrase is linked by a later comment so headed; every other hit stays pending. `records`
// holds each pending card's open records, comments as read, for the retry. Never rejects. Its lines carry card
// numbers and counts only: comment text is untrusted, and a parse failure's message can quote it.
/** @returns {Promise<{ incomplete: boolean, lines: string[], records: Array<{ number: number, closed: boolean, comment: { id: number, node_id?: unknown, body: string, user?: { login?: unknown } } }> }>} */
export async function readDeferredCleanup(config, read) {
  try {
    const tracker = trackerOf(config);
    if (tracker !== trackerOf({})) {
      return { incomplete: false, lines: [`deferred cleanup: not applicable, the ${tracker} tracker keeps no Cleanup pending record`], records: [] };
    }
    const repository = `${config.BOARD_OWNER}/${config.BOARD_REPOSITORY}`;
    const query = `repo:${repository} is:issue in:comments "Cleanup pending"`;
    const search = parseSearch((await read(['api', '-X', 'GET', '--paginate', '--slurp', 'search/issues', '-f', `q=${query}`, '-f', 'per_page=100']))());
    const comments = await Promise.all(search.hits.map(async (number) => {
      try {
        return parseComments((await read(['api', '--paginate', '--slurp', `repos/${repository}/issues/${number}/comments?per_page=100`]))());
      } catch {
        return null;
      }
    }));
    const unread = search.hits.filter((_, index) => comments[index] === null);
    const pending = search.hits.filter((_, index) => comments[index] !== null && !isSettled(comments[index]));
    const reasons = [
      search.incompleteResults && 'the search reported incomplete results',
      search.total > search.hits.length && `the search found ${search.total} card(s) but returned ${search.hits.length}`,
      unread.length > 0 && `${unread.length} card(s) could not be read`,
    ].filter(Boolean);
    const cards = (label, numbers) => (numbers.length > 0 ? [`deferred cleanup ${label}: ${numbers.map((number) => `#${number}`).join(' ')}`] : []);
    return {
      incomplete: reasons.length > 0,
      lines: [
        `deferred cleanup: ${reasons.length > 0 ? `incomplete (${reasons.join('; ')})` : 'complete'}, ${search.hits.length} card(s) found, ${pending.length} pending`,
        ...cards('pending', pending),
        ...cards('unread', unread),
      ],
      records: pending.flatMap((number) => openRecords(comments[search.hits.indexOf(number)]).map((comment) => ({ number, closed: search.closed.has(number), comment }))),
    };
  } catch {
    return { incomplete: true, lines: ['deferred cleanup: incomplete (the search failed), no card read'], records: [] };
  }
}

// Whether a comment carries the helper's record block at all; a comment without one is a hand-written record, left
// for manual settling.
const carriesBlock = (body) => {
  const [heading, gap, version] = body.split('\n');
  return heading === PENDING_HEADING && gap === '' && version === BLOCK_VERSION;
};

// The record block, read strictly in the order --record writes it and closed by an empty line, with the helper
// arguments it names; null for anything else, including a job other than the number of the card carrying it.
function parseBlock(body, number) {
  const lines = body.split('\n');
  let at = 3;
  const take = (pattern) => {
    const match = pattern.exec(lines[at] ?? '');
    if (match) at += 1;
    return match;
  };
  const takeAll = (pattern) => {
    const matches = [];
    for (let match = take(pattern); match; match = take(pattern)) matches.push(match);
    return matches;
  };
  const host = take(/^host: (\S+)$/);
  const repository = take(/^repository: ([^\s/]+\/[^\s/]+)$/);
  const job = take(/^job: ([1-9]\d*)$/);
  const pr = take(/^pr: (\S+)$/);
  const scratch = takeAll(/^scratch: (\d+:\d+) (.+)$/);
  const outer = takeAll(/^outer folder: (\d+:\d+) (.+)$/);
  const unreadable = takeAll(/^unreadable: (?:scratch|outer folder) (.+)$/).map((match) => match[1]);
  const reportedAt = at;
  const reported = takeAll(/^reported: (.+)$/).map((match) => match[1]);
  if (!host || !repository || !job || job[1] !== String(number) || lines[at] !== '') return null;
  const targets = [...scratch.map(([, identity, path]) => ({ flag: '--scratch', identity, path })),
    ...outer.map(([, identity, path]) => ({ flag: '--outer-folder', identity, path }))];
  const all = [job[1], ...(pr ? ['--pr', pr[1]] : []), ...targets.flatMap(({ flag, path }) => [flag, path])];
  if (parseCleanupArgs(all).error) return null;
  return {
    host: host[1], repository: repository[1], job: job[1], pr: pr?.[1], targets, unreadable, reported,
    outerTargets: outer.map(([, , path]) => path),
    withReported: (entries, added = []) => [...lines.slice(0, reportedAt), ...added, ...entries.map((entry) => `reported: ${entry}`), ...lines.slice(at)].join('\n'),
  };
}

// A target's device and inode, or null when it is absent; any other failure to read it throws.
const identityOf = (path) => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}` : null;
};

// The last editor of a comment, read by its node id; null when it was never edited. Throws on any other reply.
const editorOf = (gh, nodeId) => {
  const query = 'query($id: ID!) { node(id: $id) { ... on IssueComment { editor { login } } } }';
  const node = JSON.parse(gh(['api', 'graphql', '-f', `query=${query}`, '-f', `id=${nodeId}`])).data?.node;
  if (!isObject(node) || !(node.editor === null || typeof node.editor?.login === 'string')) throw new Error('the editor reply is not readable');
  return node.editor?.login ?? null;
};

// The default helper: a job run in this process.
function cleanupInProcess(args, identities) {
  const seams = jobSeams();
  if (!seams) return { lines: ['closeout-cleanup: git is not available'], exitCode: 1 };
  return cleanupJob({ ...parseCleanupArgs(args), identities }, seams);
}

// Retries each open record in `list`, as readDeferredCleanup returns it. `cleanup(args, identities)` runs the helper,
// given each present target's recorded device and inode by path, and returns its { lines, retentions, exitCode };
// `gh(args)` returns gh's output or throws. A record whose run retains nothing is edited to Cleanup resolved;
// otherwise each hold not yet among its `reported:` lines is printed once and the `reported:` set becomes the current
// holds, and a hold is printed only once the edit recording it lands. A hold is `<subject>: <reason>` from the
// helper's retained line, so a changed holder is a new hold; a target whose identity could not be recorded is always a
// hold, never resolved. `incomplete` is true when the login read, an editor read, a run or an edit failed, or an own
// record's block is unreadable or was last edited by another account; such a record is counted unreadable and never
// acted on. A record whose card is open is not retried. An outer folder the helper first retains is added to the
// edited record.
// Never rejects.
/**
 * @param list the deferred cleanup list readDeferredCleanup returned
 * @param {{ gh?: (args: string[]) => string, hostname?: string, repository: string, cleanup?: (args: string[], identities: Record<string, string>) => { lines: string[], retentions?: Array<{ kind: string, subject: string }>, exitCode: number } }} options
 * @returns {Promise<{ incomplete: boolean, lines: string[] }>}
 */
export async function retryDeferredCleanup(list, { gh = ghExec, hostname = osHostname(), repository, cleanup = cleanupInProcess }) {
  const lines = [];
  const reasons = [];
  const counts = { retried: 0, resolved: 0, held: 0, unreadable: 0 };
  const blocks = list.records.filter(({ comment }) => carriesBlock(comment.body));
  const login = blocks.length > 0 ? readGitHubLogin(gh) : null;
  if (blocks.length > 0 && login === null) reasons.push('the signed-in GitHub login could not be read');
  for (const { number, closed, comment } of login === null ? [] : blocks) {
    if (comment.user?.login !== login || !closed) continue;
    let editor;
    try {
      editor = editorOf(gh, comment.node_id);
    } catch {
      reasons.push(`the last editor of the record on #${number} could not be read`);
      continue;
    }
    const block = editor === null || editor === login ? parseBlock(comment.body, number) : null;
    if (!block) {
      counts.unreadable += 1;
      reasons.push(editor === null || editor === login ? `the record on #${number} could not be read` : `the record on #${number} was last edited by another account`);
      continue;
    }
    if (block.host !== hostname || block.repository.toLowerCase() !== repository.toLowerCase()) continue;
    let present;
    try {
      present = block.targets.filter(({ identity, path }) => identityOf(path) === identity);
    } catch {
      reasons.push(`a target of the record on #${number} could not be read`);
      continue;
    }
    const args = [block.job, ...(block.pr ? ['--pr', block.pr] : []), ...present.flatMap(({ flag, path }) => [flag, path])];
    const identities = Object.fromEntries(present.map(({ identity, path }) => [path, identity]));
    counts.retried += 1;
    let result;
    try {
      result = cleanup(args, identities);
    } catch {
      result = null;
    }
    if (!result || ![0, 3, 4].includes(result.exitCode)) {
      reasons.push(`the cleanup helper failed on #${number}`);
      continue;
    }
    const retainedLines = result.lines.filter((line) => line.startsWith('retained '));
    const holds = [
      ...(result.retentions ?? []).map(({ kind, subject }, index) => `${subject}: ${retainedLines[index].slice(`retained ${kind} ${subject}: `.length)}`),
      ...block.unreadable.map((path) => `${path}: its identity could not be recorded`),
    ];
    const edit = (body) => {
      try {
        gh(['api', '-X', 'PATCH', `repos/${repository}/issues/comments/${comment.id}`, '-f', `body=${body}`]);
        return true;
      } catch {
        reasons.push(`the record on #${number} could not be edited`);
        return false;
      }
    };
    if (holds.length === 0) {
      // The discovery search must stop finding a resolved record.
      const body = `**Cleanup resolved**\n${comment.body.split('\n').slice(1).join('\n').replace(DISCOVERY_PHRASE, 'cleanup$1cleared')}`;
      if (edit(body)) {
        counts.resolved += 1;
        lines.push(`cleanup resolved #${number}`);
      }
      continue;
    }
    counts.held += 1;
    const added = [];
    result.retentions?.forEach(({ kind, subject }) => {
      if (kind !== 'outer folder' || block.outerTargets.includes(subject)) return;
      try {
        const found = identityOf(subject);
        if (found === null) throw new Error('absent');
        added.push(`outer folder: ${found} ${subject}`);
      } catch {
        reasons.push(`the outer folder retained on #${number} could not be read`);
      }
    });
    const fresh = holds.filter((hold) => !block.reported.includes(hold));
    if ((fresh.length > 0 || added.length > 0 || block.reported.some((entry) => !holds.includes(entry))) && edit(block.withReported(holds, added))) {
      for (const hold of fresh) lines.push(`cleanup held #${number}: ${hold}`);
    }
  }
  lines.push(`cleanup retry: ${reasons.length > 0 ? `incomplete (${reasons.join('; ')})` : 'complete'}, ${counts.retried} retried, ${counts.resolved} resolved, ${counts.held} held, ${counts.unreadable} unreadable`);
  return { incomplete: reasons.length > 0, lines };
}
