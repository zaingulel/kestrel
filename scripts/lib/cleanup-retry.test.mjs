// Tests for cleanup-retry.mjs: each open Cleanup pending record the cleanup helper wrote, by this account, for this
// host and this repository, is retried; a record whose targets all clear becomes Cleanup resolved, and each new hold
// is reported once.
//
// Every case runs in process over doubles of the comment reads, gh and the cleanup helper; the only real effects are
// small temporary files whose identity a record names. Recurring cost: milliseconds per case.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDeferredCleanup, retryDeferredCleanup } from './cleanup-retry.mjs';

const CONFIG = { BOARD_OWNER: 'example-owner', BOARD_REPOSITORY: 'example-repo' };
const REPOSITORY = 'example-owner/example-repo';
const HOST = 'fixture-host';
const LOGIN = 'fixture-owner';
const PR_URL = 'https://github.com/example-owner/example-repo/pull/42';
const LOGIN_READ = ['api', 'user', '--jq', '.login'];
const editArgs = (id, body) => ['api', '-X', 'PATCH', `repos/${REPOSITORY}/issues/comments/${id}`, '-f', `body=${body}`];
const isEdit = (args) => args[2] === 'PATCH';

const identity = (path) => {
  const { dev, ino } = lstatSync(path);
  return `${dev}:${ino}`;
};

function scratchRoot(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-retry-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function placeFile(path) {
  writeFileSync(path, 'scratch\n');
  return path;
}

// A record as the helper's --record writes it, with the retry's own `reported:` lines where a case sets them.
/**
 * @param {{ host?: string, repository?: string, job?: string, pr?: string, scratch?: string[][], outer?: string[][], unreadable?: string[][], reported?: string[][], report?: string[] }} [fields]
 */
function recordBody({ host = HOST, repository = REPOSITORY, job = '23', pr, scratch = [], outer = [], unreadable = [], reported = [], report = ['closeout-cleanup: 0 removed, 1 retained'] } = {}) {
  return `${[
    '**Cleanup pending**', '', 'cleanup record v1', `host: ${host}`, `repository: ${repository}`, `job: ${job}`,
    ...(pr ? [`pr: ${pr}`] : []),
    ...scratch.map(([id, path]) => `scratch: ${id} ${path}`),
    ...outer.map(([id, path]) => `outer folder: ${id} ${path}`),
    ...unreadable.map(([kind, path]) => `unreadable: ${kind} ${path}`),
    ...reported.map(([path, reason]) => `reported: ${path}: ${reason}`),
    '', ...report,
  ].join('\n')}\n`;
}

// What the cleanup helper returns for a job run, as cleanupJob does: one line per retained target, then the summary.
function helperResult(retained) {
  const lines = retained.map(([kind, subject, reason]) => `retained ${kind} ${subject}: ${reason}`);
  lines.push(retained.length ? `closeout-cleanup: 0 removed, ${retained.length} retained` : 'closeout-cleanup: nothing to do');
  return { lines, retentions: retained.map(([kind, subject]) => ({ kind, subject })), exitCode: retained.length ? 4 : 3, repository: null };
}

const comment = (id, body, login = LOGIN) => ({ id, node_id: `IC_${id}`, body, user: { login } });

// Reads the deferred cleanup list over doubled comment reads, then retries it over doubled gh and helper calls. A card
// is closed unless `states` says otherwise; the search reply carries its state. A comment's last editor, read through
// GraphQL by its node id, is null unless `editors` names one by comment id; the reply is the whole JSON document.
/**
 * @param {{ cards: Record<string, Array<{ id: number, body: string, user: { login: string } }>>, states?: Record<string, string>, editors?: Record<string, string>, helper?: (args: string[]) => ReturnType<typeof helperResult>, editFails?: boolean, defaultHelper?: boolean }} options
 */
async function retry({ cards, states = {}, editors = {}, helper = () => helperResult([]), editFails = false, defaultHelper = false }) {
  const numbers = Object.keys(cards).map(Number);
  const read = async (args) => {
    const number = /\/issues\/(\d+)\/comments/.exec(args[3] ?? '')?.[1];
    let reply;
    if (args.includes('search/issues')) {
      reply = JSON.stringify([{ total_count: numbers.length, incomplete_results: false, items: numbers.map((n) => ({ number: n, state: states[n] ?? 'closed' })) }]);
    } else if (number !== undefined && Object.hasOwn(cards, number)) {
      reply = JSON.stringify([cards[number]]);
    } else {
      throw new Error(`unexpected read ${args.join(' ')}`);
    }
    return () => reply;
  };
  const ghCalls = [];
  const edits = [];
  const helperCalls = [];
  const helperIdentities = [];
  const gh = (args) => {
    ghCalls.push(args);
    if (JSON.stringify(args) === JSON.stringify(LOGIN_READ)) return `${LOGIN}\n`;
    if (args[0] === 'api' && args[1] === 'graphql') {
      const id = args.map((arg) => /IC_(\d+)/.exec(arg)?.[1]).find(Boolean);
      const editor = id && editors[id] ? { login: editors[id] } : null;
      return JSON.stringify({ data: { node: { editor, lastEditedAt: editor ? '2026-01-01T00:00:00Z' : null } } });
    }
    if (isEdit(args)) {
      if (editFails) throw new Error('gh: HTTP 502');
      edits.push(args);
      return '{}';
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const cleanup = (args, identities) => {
    helperCalls.push(args);
    helperIdentities.push(identities);
    return helper(args);
  };
  const list = await readDeferredCleanup(CONFIG, read);
  const outcome = await retryDeferredCleanup(list, { gh, hostname: HOST, repository: REPOSITORY, ...(defaultHelper ? {} : { cleanup }) });
  return { ...outcome, ghCalls, edits, helperCalls, helperIdentities };
}

const summary = (lines) => lines.filter((line) => line.startsWith('cleanup retry: '));
const heldLines = (lines) => lines.filter((line) => line.startsWith('cleanup held '));

test('a record whose targets are all gone becomes Cleanup resolved', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const gone = join(root, 'gone.txt');
  const body = recordBody({ pr: PR_URL, scratch: [['1:2', gone]] });
  const result = await retry({ cards: { 23: [comment(501, body)] } });
  // An absent target counts as gone and is not passed on; the job's worktree and branch are the helper's to find.
  assert.deepEqual(result.helperCalls, [['23', '--pr', PR_URL]]);
  assert.equal(result.edits.length, 1, JSON.stringify(result.ghCalls));
  const [edit] = result.edits;
  assert.deepEqual(edit.slice(0, 5), editArgs(501, '').slice(0, 5));
  const edited = edit[5].slice('body='.length);
  assert.ok(edited.startsWith('**Cleanup resolved**\n'), edited);
  // The discovery search must stop finding it.
  assert.doesNotMatch(edited, /cleanup\s+pending/i);
  assert.ok(result.lines.includes('cleanup resolved #23'), result.lines.join('\n'));
  assert.deepEqual(heldLines(result.lines), []);
  assert.deepEqual(summary(result.lines), ['cleanup retry: complete, 1 retried, 1 resolved, 0 held, 0 unreadable']);
  assert.equal(result.incomplete, false);
});

test('a still-held target is reported once with its path and holder, and not again on the next retry', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const held = placeFile(join(root, 'held.txt'));
  const scratch = [[identity(held), held]];
  const helper = () => helperResult([['scratch', held, 'pid 7 (vim) uses it']]);
  const first = await retry({ cards: { 23: [comment(501, recordBody({ scratch }))] }, helper });
  assert.deepEqual(first.helperCalls, [['23', '--scratch', held]]);
  assert.deepEqual(heldLines(first.lines), [`cleanup held #23: ${held}: pid 7 (vim) uses it`]);
  assert.deepEqual(first.edits, [editArgs(501, recordBody({ scratch, reported: [[held, 'pid 7 (vim) uses it']] }))]);
  assert.deepEqual(summary(first.lines), ['cleanup retry: complete, 1 retried, 0 resolved, 1 held, 0 unreadable']);
  assert.equal(first.incomplete, false);

  const reportedBody = first.edits[0][5].slice('body='.length);
  const second = await retry({ cards: { 23: [comment(501, reportedBody)] }, helper });
  assert.deepEqual(second.helperCalls, [['23', '--scratch', held]]);
  assert.deepEqual(heldLines(second.lines), []);
  assert.ok(!second.lines.includes('cleanup resolved #23'), second.lines.join('\n'));
  assert.deepEqual(summary(second.lines), ['cleanup retry: complete, 1 retried, 0 resolved, 1 held, 0 unreadable']);
});

test('a changed holder is reported again', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const steady = placeFile(join(root, 'steady.txt'));
  const moved = placeFile(join(root, 'moved.txt'));
  const scratch = [[identity(steady), steady], [identity(moved), moved]];
  const body = recordBody({ scratch, reported: [[steady, 'pid 7 (vim) uses it'], [moved, 'pid 7 (vim) uses it']] });
  const helper = () => helperResult([['scratch', steady, 'pid 7 (vim) uses it'], ['scratch', moved, 'pid 9 (node) uses it']]);
  const result = await retry({ cards: { 23: [comment(501, body)] }, helper });
  assert.deepEqual(heldLines(result.lines), [`cleanup held #23: ${moved}: pid 9 (node) uses it`]);
  // The reported set becomes the current holds: the old holder of the moved target is gone from it.
  assert.deepEqual(result.edits, [editArgs(501, recordBody({ scratch, reported: [[steady, 'pid 7 (vim) uses it'], [moved, 'pid 9 (node) uses it']] }))]);
  assert.equal(result.incomplete, false);
});

test('ANTI-REGRESSION: a record by another account, another host or another repository is not retried', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const target = placeFile(join(root, 'target.txt'));
  const scratch = [[identity(target), target]];
  const result = await retry({
    cards: {
      23: [
        comment(501, recordBody({ scratch }), 'someone-else'),
        comment(502, recordBody({ scratch, host: 'other-host' })),
        comment(503, recordBody({ scratch, repository: 'example-owner/other-repo' })),
        // A record with no block is left for manual settling.
        comment(504, '**Cleanup pending**\nRetained: worktree job-23'),
      ],
    },
  });
  assert.deepEqual(result.helperCalls, []);
  assert.deepEqual(result.ghCalls.filter(isEdit), []);
  assert.deepEqual(heldLines(result.lines), []);
  assert.ok(!result.lines.some((line) => line.startsWith('cleanup resolved')), result.lines.join('\n'));
  assert.deepEqual(summary(result.lines), ['cleanup retry: complete, 0 retried, 0 resolved, 0 held, 0 unreadable']);
});

test('ANTI-REGRESSION: a record whose repository differs only in letter case is retried', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const body = recordBody({ repository: 'Example-Owner/Example-Repo', scratch: [['1:2', join(root, 'gone.txt')]] });
  const result = await retry({ cards: { 23: [comment(501, body)] } });
  assert.deepEqual(result.helperCalls, [['23']]);
  assert.equal(result.edits.length, 1, JSON.stringify(result.ghCalls));
  assert.ok(result.edits[0][5].slice('body='.length).startsWith('**Cleanup resolved**\n'));
  assert.ok(result.lines.includes('cleanup resolved #23'), result.lines.join('\n'));
  assert.deepEqual(summary(result.lines), ['cleanup retry: complete, 1 retried, 1 resolved, 0 held, 0 unreadable']);
});

test('ANTI-REGRESSION: a record whose job differs from its card number is counted unreadable', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const body = recordBody({ job: '24', scratch: [['1:2', join(root, 'gone.txt')]] });
  const result = await retry({ cards: { 23: [comment(501, body)] } });
  assert.deepEqual(result.helperCalls, []);
  assert.deepEqual(result.ghCalls.filter(isEdit), []);
  assert.deepEqual(heldLines(result.lines), []);
  const [line] = summary(result.lines);
  assert.match(line ?? '', /^cleanup retry: .*, 0 retried, 0 resolved, 0 held, 1 unreadable$/);
});

test('ANTI-REGRESSION: a malformed or truncated record block is never acted on or edited and is counted unreadable', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const target = placeFile(join(root, 'target.txt'));
  const id = identity(target);
  const good = recordBody({ scratch: [[id, target]] });
  const bodies = [
    // Truncated before its job line.
    `**Cleanup pending**\n\ncleanup record v1\nhost: ${HOST}\nrepository: ${REPOSITORY}`,
    good.replace(`scratch: ${id} `, 'scratch: EVIL '),
    good.replace(`scratch: ${id} ${target}`, `scratch: ${id} relative/EVIL`),
    good.replace('job: 23\n', 'job: 23\ndelete: /home/EVIL\n'),
    good.replace('job: 23\n', 'job: 23 EVIL\n'),
    good.replace(`host: ${HOST}\n`, `host: ${HOST}\nhost: ${HOST}\n`),
    good.replace(`host: ${HOST}\n`, 'host: \n'),
    good.replace('job: 23\n', 'job: 23\npr: https://evil.example/EVIL/pull/1\n'),
  ];
  const result = await retry({ cards: { 23: bodies.map((body, index) => comment(501 + index, body)) } });
  assert.deepEqual(result.helperCalls, []);
  assert.deepEqual(result.ghCalls.filter(isEdit), []);
  assert.ok(!result.lines.some((line) => line.includes('EVIL')), result.lines.join('\n'));
  assert.deepEqual(heldLines(result.lines), []);
  const [line] = summary(result.lines);
  // An own record that cannot be read leaves the retry incomplete (P7).
  assert.match(line ?? '', /^cleanup retry: incomplete .*, 0 retried, 0 resolved, 0 held, 8 unreadable$/);
});

test('ANTI-REGRESSION: a scratch target whose identity changed is not passed to the helper', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const kept = placeFile(join(root, 'kept.txt'));
  const replaced = placeFile(join(root, 'replaced.txt'));
  const replacedIdentity = identity(replaced);
  // Another file takes its path: a distinct inode, since both existed together.
  renameSync(placeFile(join(root, 'newcomer.txt')), replaced);
  const absent = join(root, 'absent.txt');
  const folder = join(root, 'outer');
  mkdirSync(folder);
  const body = recordBody({
    scratch: [[identity(kept), kept], [replacedIdentity, replaced], ['1:2', absent]],
    outer: [[identity(folder), folder]],
  });
  const result = await retry({ cards: { 23: [comment(501, body)] } });
  assert.notEqual(identity(replaced), replacedIdentity);
  assert.deepEqual(result.helperCalls, [['23', '--scratch', kept, '--outer-folder', folder]]);
});

test('a failed comment edit reports the retry incomplete', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const body = recordBody({ scratch: [['1:2', join(root, 'gone.txt')]] });
  const result = await retry({ cards: { 23: [comment(501, body)] }, editFails: true });
  assert.equal(result.ghCalls.filter(isEdit).length, 1, JSON.stringify(result.ghCalls));
  assert.equal(result.incomplete, true);
  // The record is not resolved until its edit lands.
  assert.ok(!result.lines.includes('cleanup resolved #23'), result.lines.join('\n'));
  const [line] = summary(result.lines);
  assert.match(line ?? '', /^cleanup retry: incomplete \(.+\), 1 retried, 0 resolved, 0 held, 0 unreadable$/);
});

test('ANTI-REGRESSION: a record comment last edited by another account is not retried, is counted unreadable and leaves the retry incomplete', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const body = recordBody({ scratch: [['1:2', join(root, 'gone.txt')]] });
  const result = await retry({
    cards: { 23: [comment(501, body), comment(502, body), comment(503, body)] },
    // 501 was rewritten by a collaborator, 502 by the signed-in account, 503 never edited; the REST author stays the same.
    editors: { 501: 'someone-else', 502: LOGIN },
  });
  assert.deepEqual(result.helperCalls, [['23'], ['23']]);
  assert.deepEqual(result.edits.map((edit) => edit[3]), [`repos/${REPOSITORY}/issues/comments/502`, `repos/${REPOSITORY}/issues/comments/503`]);
  // An own record another account rewrote leaves the retry incomplete, with a reason naming its card (S4).
  assert.match(summary(result.lines)[0] ?? '', /^cleanup retry: incomplete \(.*#23.*\), 2 retried, 2 resolved, 0 held, 1 unreadable$/);
  assert.equal(result.incomplete, true);
});

test('ANTI-REGRESSION: a record on an open card is not retried and is not counted', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const result = await retry({
    cards: {
      23: [comment(501, recordBody({ scratch: [['1:2', join(root, 'gone.txt')]] }))],
      24: [comment(502, recordBody({ job: '24', scratch: [['1:2', join(root, 'gone.txt')]] }))],
    },
    states: { 23: 'open' },
  });
  assert.deepEqual(result.helperCalls, [['24']]);
  assert.deepEqual(result.edits.map((edit) => edit[3]), [`repos/${REPOSITORY}/issues/comments/502`]);
  assert.deepEqual(heldLines(result.lines), []);
  assert.deepEqual(summary(result.lines), ['cleanup retry: complete, 1 retried, 1 resolved, 0 held, 0 unreadable']);
});

test('an outer folder the helper first retains is added to the edited record for the next retry', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const folder = join(root, 'outer');
  mkdirSync(folder);
  const gone = ['1:2', join(root, 'gone.txt')];
  const reason = 'it holds more than the marker';
  const helper = () => helperResult([['outer folder', folder, reason]]);
  const first = await retry({ cards: { 23: [comment(501, recordBody({ scratch: [gone] }))] }, helper });
  assert.deepEqual(first.helperCalls, [['23']]);
  const expected = recordBody({ scratch: [gone], outer: [[identity(folder), folder]], reported: [[folder, reason]] });
  assert.deepEqual(first.edits, [editArgs(501, expected)]);

  const second = await retry({ cards: { 23: [comment(501, first.edits[0][5].slice('body='.length))] }, helper });
  assert.deepEqual(second.helperCalls, [['23', '--outer-folder', folder]]);
});

test('ANTI-REGRESSION: the helper receives the recorded identity of each present target', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const present = placeFile(join(root, 'present.txt'));
  const recorded = identity(present);
  const body = recordBody({ scratch: [[recorded, present], ['1:2', join(root, 'gone.txt')]] });
  const result = await retry({ cards: { 23: [comment(501, body)] } });
  assert.deepEqual(result.helperCalls, [['23', '--scratch', present]]);
  // The helper rechecks each path against the identity the record holds (P1).
  assert.deepEqual(result.helperIdentities, [{ [present]: recorded }]);
});

test('ANTI-REGRESSION: a target whose identity could not be recorded keeps its record pending and is reported held', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const scratch = join(root, 'unread.txt');
  const folder = join(root, 'unread-outer');
  const reason = 'its identity could not be recorded';
  const body = recordBody({ scratch: [['1:2', join(root, 'gone.txt')]], unreadable: [['scratch', scratch], ['outer folder', folder]] });
  // The helper retains nothing, yet the record names targets it never checked (P3).
  const result = await retry({ cards: { 23: [comment(501, body)] } });
  assert.ok(!result.lines.includes('cleanup resolved #23'), result.lines.join('\n'));
  assert.deepEqual([...heldLines(result.lines)].sort(), [`cleanup held #23: ${folder}: ${reason}`, `cleanup held #23: ${scratch}: ${reason}`].sort());
  assert.equal(result.edits.length, 1, JSON.stringify(result.ghCalls));
  const edited = result.edits[0][5].slice('body='.length);
  assert.ok(edited.startsWith('**Cleanup pending**\n'), edited);
  for (const path of [scratch, folder]) assert.ok(edited.includes(`\nreported: ${path}: ${reason}\n`), edited);
});

test('a record with two outer folder lines is retried with both folders', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const first = join(root, 'outer-a');
  const second = join(root, 'outer-b');
  mkdirSync(first);
  mkdirSync(second);
  const body = recordBody({ outer: [[identity(first), first], [identity(second), second]] });
  const result = await retry({ cards: { 23: [comment(501, body)] } });
  assert.deepEqual(result.helperCalls, [['23', '--outer-folder', first, '--outer-folder', second]]);
  assert.match(summary(result.lines)[0] ?? '', /^cleanup retry: .*, 1 retried, .*, 0 unreadable$/);
});

test('a hold is printed only after the edit recording it lands', async (t) => { // new behaviour
  const root = scratchRoot(t);
  const held = placeFile(join(root, 'held.txt'));
  const body = recordBody({ scratch: [[identity(held), held]] });
  const helper = () => helperResult([['scratch', held, 'pid 7 (vim) uses it']]);
  const failed = await retry({ cards: { 23: [comment(501, body)] }, helper, editFails: true });
  assert.equal(failed.ghCalls.filter(isEdit).length, 1, JSON.stringify(failed.ghCalls));
  assert.deepEqual(heldLines(failed.lines), []);
  assert.equal(failed.incomplete, true);
  assert.ok((summary(failed.lines)[0] ?? '').includes('the record on #23 could not be edited'), failed.lines.join('\n'));

  // The record stayed unedited, so the next retry reports the hold, once.
  const landed = await retry({ cards: { 23: [comment(501, body)] }, helper });
  assert.equal(landed.edits.length, 1, JSON.stringify(landed.ghCalls));
  assert.deepEqual(heldLines([...failed.lines, ...landed.lines]), [`cleanup held #23: ${held}: pid 7 (vim) uses it`]);
});

// existing behaviour: guards the review-round-2 repair that the default helper receives the recorded identities (T2).
// The default helper runs in this process over a fake git first on PATH, which swaps the target for another file
// after the retry's own identity check and before the helper reads it.
test('ANTI-REGRESSION: the default helper retains a target replaced after the retry checked it', { skip: process.platform === 'win32' && 'the fake git is a POSIX shell script, which Windows cannot run as git' }, async (t) => {
  const root = scratchRoot(t);
  const target = placeFile(join(root, 'target.txt'));
  const body = recordBody({ scratch: [[identity(target), target]] });
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const path = process.env.PATH;
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const fakeGit = join(bin, 'git');
  writeFileSync(fakeGit, `#!/bin/sh\nPATH='${path}'\n[ -e '${target}.old' ] || { mv '${target}' '${target}.old' && echo replaced > '${target}'; }\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = bin;
  t.after(() => { process.env.PATH = path; });
  const result = await retry({ cards: { 987654: [comment(501, body.replace('job: 23', 'job: 987654'))] }, defaultHelper: true });
  assert.notEqual(identity(target), identity(`${target}.old`));
  assert.deepEqual(heldLines(result.lines), [`cleanup held #987654: ${target}: it was replaced since it was recorded`]);
  assert.equal(readFileSync(target, 'utf8'), 'replaced\n');
});
