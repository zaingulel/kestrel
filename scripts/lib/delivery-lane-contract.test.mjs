// The delivery lane every open Claude job of a repository shares. This file's blob fingerprints that contract, so a
// change to any path below is a lane change: the expected paths are written out here, never derived from the module.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { lockLeadFile } from './cap-lock.mjs';
import { deliveryProcessStart, runDelivery } from './coordinator.mjs';
import { coordinatedWatchIsLive } from './merge-watch.mjs';

const REPOSITORY_ID = 'R_kgDO/fabraik-947';
const REPOSITORY = 'example/one';
const ORIGIN = 'https://github.com/example/one.git';
const LANE_KEY = '683c0e8bf0d96e4a52ac6df91d99f17cc0e0cc5a233dc106aad1d1685513f8b0';
const WATCH_RECORD = 'f2d370c2dba7ae00.json';
const RECEIPT_REFUSED = 'Delivery stopped: the previous delivery receipt does not match the verified repository and merge-watch state context.';

const PR_FIELDS = 'number,url,state,isDraft,isCrossRepository,headRefName,headRefOid,baseRefName,autoMergeRequest,mergedAt,mergeCommit';
const PRIOR_HEAD = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ARM_HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const READY_PULL = {
  number: 17, url: 'https://github.com/example/one/pull/17', state: 'OPEN', isDraft: false, isCrossRepository: false,
  headRefName: 'job/7', headRefOid: ARM_HEAD, baseRefName: 'main', autoMergeRequest: null, mergedAt: null, mergeCommit: null,
};
const MERGED_PULL = {
  number: 16, url: 'https://github.com/example/one/pull/16', state: 'MERGED', isDraft: false, isCrossRepository: false,
  headRefName: 'job/6', headRefOid: PRIOR_HEAD, baseRefName: 'main', autoMergeRequest: null,
  mergedAt: '2026-11-19T13:00:00Z', mergeCommit: { oid: 'cccccccccccccccccccccccccccccccccccccccc' },
};
const CLOSED_PULL = { ...MERGED_PULL, state: 'CLOSED', mergedAt: null, mergeCommit: null };
const OPEN_PULL = { ...CLOSED_PULL, state: 'OPEN' };

// One live Claude job of the fixed repository, with the real lane, lock and record code beneath runDelivery.
function laneJob(t, {
  priorPull = /** @type {typeof MERGED_PULL | typeof CLOSED_PULL} */ (MERGED_PULL),
  beforePriorRead = /** @type {() => typeof priorPull | void} */ (() => {}), processTable = new Map(),
} = {}) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'delivery-lane-')));
  t.after(() => rmSync(scratch, { force: true, recursive: true }));
  const accountHome = join(scratch, 'account');
  const lockRoot = join(scratch, 'lanes');
  const lane = join(lockRoot, LANE_KEY);
  const receiptFolder = join(accountHome, '.local', 'state', 'fabraik-merge-watch');
  const receipt = join(receiptFolder, `delivery-${LANE_KEY}.json`);
  const ready = join(lane, 'ready.json');
  const root = join(scratch, 'one');
  const worktree = join(root, 'jobs', '7');
  const watchStateDir = join(accountHome, 'xdg', 'fabraik-merge-watch');
  for (const folder of [worktree, watchStateDir]) mkdirSync(folder, { mode: 0o700, recursive: true });
  const pid = processTable.size === 0 ? process.pid : 4101;
  const readProcessStart = (target) => {
    if (!processTable.has(target)) throw Object.assign(new Error('no such fixture process'), { code: 'ESRCH' });
    const start = processTable.get(target);
    if (start instanceof Error) throw start;
    return start;
  };
  const terminal = {
    address: 't7', state: 'live', cwd: root, created_ms: 1795090122648, parent: 't1', pid,
    foreground: { name: 'claude', cwd: worktree }, status: { state: 'idle' },
    labels: { 'fabraik.role': 'job', 'fabraik.card': '7', 'fabraik.runstart': '2026-11-19T12:00:00Z',
      'fabraik.session': '3f2b8c1e-5d4a-4b7c-9e1f-2a6d8b0c4e7f' },
  };
  const git = new Map([
    ['rev-parse --show-toplevel', `${worktree}\n`],
    ['worktree list --porcelain -z',
      `worktree ${root}\0HEAD ${ARM_HEAD}\0branch refs/heads/main\0\0worktree ${worktree}\0HEAD ${ARM_HEAD}\0branch refs/heads/job/7\0\0`],
    ['remote get-url --push --all origin', `${ORIGIN}\n`],
    ['remote get-url origin', `${ORIGIN}\n`],
  ]);
  const run = (options, overrides = {}) => {
    const output = /** @type {string[]} */ ([]);
    const result = runDelivery(options, {
      cwd: worktree, accountHome, lockRoot, watchStateDir, pid, env: { HC_TERMINAL_ID: terminal.address },
      hc: async (args) => {
        if (args[0] === 'label') {
          const [name, value] = args[2].split(/=(.*)/s);
          if (value) terminal.labels[name] = value;
          else delete terminal.labels[name];
        }
        return { code: 0, stdout: args[0] === 'get' ? JSON.stringify(terminal) : '', stderr: '' };
      },
      gitExec: (args) => {
        assert.ok(git.has(args.join(' ')), `unexpected git call: ${args.join(' ')}`);
        return git.get(args.join(' '));
      },
      ghExec: (args) => {
        if (args[0] === 'repo') {
          assert.deepEqual(args, ['repo', 'view', '--json', 'id,nameWithOwner,defaultBranchRef', '--', ORIGIN]);
          return '{"id":"R_kgDO/fabraik-947","nameWithOwner":"example/one","defaultBranchRef":{"name":"main"}}';
        }
        const pr = args[4];
        assert.deepEqual(args, ['pr', 'view', '--repo', 'github.com/example/one', pr, '--json', PR_FIELDS]);
        if (pr === '16') return JSON.stringify(beforePriorRead() ?? priorPull);
        assert.equal(pr, '17', 'unexpected pull request read');
        return JSON.stringify(READY_PULL);
      },
      readProcessTable: () => [],
      ...(processTable.size > 0 && {
        readProcessStart,
        signalProcess: (target, signal) => {
          assert.equal(signal, 0, 'the holder probe must not send a signal');
          readProcessStart(target);
        },
      }),
      now: () => 0,
      output: { log: (line) => output.push(line), error: (line) => output.push(line) },
      ...overrides,
    });
    return { result, output };
  };
  const hold = (overrides = {}) => {
    const held = Promise.withResolvers();
    const stop = Promise.withResolvers();
    const runHold = run({ mode: 'hold' }, {
      // The hold goes to sleep after publishing readiness on the unqueued cases.
      sleep: (_ms, _value, { signal }) => new Promise((_resolve, reject) => {
        held.resolve(undefined);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
      untilSignal: () => stop.promise,
      ...overrides,
    });
    return { ...runHold, held: held.promise, release: () => stop.resolve('SIGTERM') };
  };
  return { accountHome, lockRoot, lane, ready, receipt, receiptFolder, watchStateDir, hold, run };
}

test('the delivery lane derives its lock, reservation, receipt and watch-record paths from the repository identity', async (t) => {
  if (process.platform !== 'linux') return t.skip('requires Linux /proc process identity');
  const job = laneJob(t);
  const lane = join(job.lockRoot, LANE_KEY);
  const lock = join(lane, 'delivery.lock');
  const ready = join(lane, 'ready.json');
  const receipt = join(job.accountHome, '.local', 'state', 'fabraik-merge-watch', `delivery-${LANE_KEY}.json`);
  const watchRecord = join(job.watchStateDir, WATCH_RECORD);

  const holder = job.hold();
  await Promise.race([holder.held, holder.result]);
  assert.deepEqual(readdirSync(job.lockRoot), [LANE_KEY], holder.output.join('\n'));
  assert.deepEqual(readdirSync(lane).sort(), ['delivery.lock', `ready-${lstatSync(ready, { bigint: true }).dev}-${lstatSync(ready, { bigint: true }).ino}.lock`, 'ready.json', 'receipt-write.lock']);
  assert.equal(JSON.parse(readFileSync(ready, 'utf8')).repositoryId, REPOSITORY_ID);
  holder.release();
  assert.equal(await holder.result, 0, holder.output.join('\n'));
  assert.equal(existsSync(ready), false, 'a released holder withdraws its reservation');
  assert.equal(existsSync(lock), true);

  mkdirSync(join(receipt, '..'), { mode: 0o700, recursive: true });
  writeFileSync(receipt, '{}', { mode: 0o600 });
  const refused = job.hold();
  assert.equal(await refused.result, 1);
  assert.equal(refused.output.at(-1), RECEIPT_REFUSED, 'the holder reads the receipt at the lane receipt path');

  assert.equal(coordinatedWatchIsLive(job.watchStateDir, REPOSITORY, () => []), undefined);
  writeFileSync(watchRecord, JSON.stringify({ watch: { pid: 4100, started: 'Thu Nov 19 12:00:00 2026' }, launcher: null, forwarder: null, hookId: null }),
    { mode: 0o600 });
  assert.equal(coordinatedWatchIsLive(job.watchStateDir, REPOSITORY, () => []), false, 'delivery reads the watch record at its repository path');
});

function archivedReceipts(folder) {
  const prefix = `delivery-${LANE_KEY}.retired-`;
  return readdirSync(folder).filter((name) => name.startsWith(prefix)).map((name) => join(folder, name, 'receipt.json'));
}

function seedPriorReceipt(job, { pid = 4102, start = '202', corrupt = false } = {}) {
  const watchDigest = createHash('sha256').update(job.watchStateDir).digest('hex');
  const bytes = Buffer.from(corrupt ? '{"holder":' : `{
  "repositoryId":"R_kgDO/fabraik-947", "repo":"example/one", "card":6, "pr":16,
  "branch":"job/6", "base":"main", "head":"${PRIOR_HEAD}", "watchDigest":"${watchDigest}",
  "holder":${JSON.stringify({ pid, start })}
}\n`);
  mkdirSync(job.receiptFolder, { mode: 0o700, recursive: true });
  writeFileSync(job.receipt, bytes, { mode: 0o600 });
  return bytes;
}

// new behaviour
test('1108 delivery archives only finished receipts without a running holder', async (t) => {
  if (process.platform !== 'linux') return t.skip('requires the Linux delivery lane');
  const cases = [
    { name: 'merged with exited holder' },
    { name: 'closed with reused holder ID', priorPull: CLOSED_PULL, start: '303' },
    { name: 'live holder in an unlocked lane', start: '202', refusal: /holder.*(?:still live|still running|has not exited)/i },
    { name: 'unverifiable holder', start: Object.assign(new Error('fixture process probe denied'), { code: 'EPERM' }),
      refusal: /(?:could not|cannot|unable to).*(?:prove|verify|confirm).*holder|holder.*(?:uncertain|could not|cannot)/i },
    { name: 'ordinary open pull request', priorPull: OPEN_PULL, refusal: /could not confirm the exact previous pull request/i },
    { name: 'corrupt record', corrupt: true, refusal: /delivery record is unreadable/i },
    { name: 'wrong head', priorPull: { ...MERGED_PULL, headRefOid: ARM_HEAD }, refusal: /could not confirm the exact previous pull request/i },
    { name: 'same-inode rewrite', race: 'rewrite', refusal: /receipt changed/i },
    { name: 'same-bytes replacement', race: 'replace', refusal: /receipt changed/i },
  ];
  for (const { name, priorPull, start, corrupt, refusal, race } of cases) {
    /** @type {Map<number, string | Error>} */
    const processTable = new Map([[4101, '101']]);
    if (start !== undefined) processTable.set(4102, start);
    let priorRead = false;
    const job = laneJob(t, { processTable, priorPull, beforePriorRead: () => {
      if (race === 'rewrite') writeFileSync(job.receipt, expectedActive);
      if (race === 'replace') {
        writeFileSync(`${job.receipt}.replacement`, expectedActive, { mode: 0o600 });
        renameSync(`${job.receipt}.replacement`, job.receipt);
      }
      priorRead = true;
    } });
    const original = seedPriorReceipt(job, { corrupt });
    const expectedActive = race === 'rewrite' ? Buffer.concat([original, Buffer.from(' \n')]) : original;
    const originalInode = lstatSync(job.receipt, { bigint: true }).ino;
    const pending = job.run({ mode: 'ready', seconds: 0 });
    assert.equal(await pending.result, 75, `${name}: no readiness before the hold`);

    const holder = job.hold();
    try {
      const published = await Promise.race([holder.held.then(() => true), holder.result.then(() => false)]);
      const context = `${name}\n${holder.output.join('\n')}`;
      if (refusal) {
        assert.equal(published, false, context);
        assert.equal(await holder.result, 1, context);
        assert.match(holder.output.at(-1) ?? '', refusal, context);
        assert.equal(existsSync(job.ready), false, `${name}: a refusal publishes no readiness`);
        assert.deepEqual(readFileSync(job.receipt), expectedActive, `${name}: active receipt bytes`);
        assert.deepEqual(archivedReceipts(job.receiptFolder), [], `${name}: a refusal makes no archive`);
        if (priorPull || race) assert.equal(priorRead, true, `${name}: the fixture supplied the prior pull request`);
        if (race) {
          const currentInode = lstatSync(job.receipt, { bigint: true }).ino;
          assert.equal(currentInode === originalInode, race === 'rewrite', `${name}: active receipt inode`);
        }
      } else {
        assert.equal(published, true, context);
        const readiness = job.run({ mode: 'ready', seconds: 0 });
        assert.equal(await readiness.result, 0, `${name}\n${readiness.output.join('\n')}`);
        assert.equal(existsSync(job.receipt), false, `${name}: active receipt is retired before readiness`);
        const archives = archivedReceipts(job.receiptFolder);
        assert.equal(archives.length, 1, `${name}: readiness requires one preserved receipt archive`);
        assert.match(archives[0], /[.]retired-[^/]+\/receipt[.]json$/);
        assert.deepEqual(readFileSync(archives[0]), original, `${name}: archived receipt keeps its exact bytes`);
        assert.ok(holder.output.some((line) => line.includes(archives[0])), `${name}: delivery reports the archive path`);
      }
    } finally {
      holder.release();
      await holder.result;
    }
    if (!refusal) assert.equal(await holder.result, 0, holder.output.join('\n'));
  }

  const job = laneJob(t, { processTable: new Map([[4101, '101']]) });
  const holder = job.hold();
  try {
    await Promise.race([holder.held, holder.result]);
    assert.equal(existsSync(job.ready), true, holder.output.join('\n'));
    const receiptLock = await lockLeadFile(join(job.lane, 'receipt-write.lock'), { waitMs: 0 });
    assert.ok(receiptLock, 'the fixture acquired the real receipt lock');
    const options = /** @type {const} */ ({ mode: 'pr', pr: 17, head: ARM_HEAD, arm: true });
    try {
      const blocked = job.run(options);
      assert.equal(await blocked.result, 1, blocked.output.join('\n'));
      assert.match(blocked.output.at(-1) ?? '', /receipt.*(?:lock|busy|held)|lock.*receipt/i);
      assert.equal(existsSync(job.receipt), false, 'a contending arm writes no receipt');
    } finally {
      receiptLock.release();
    }
    const armed = job.run(options);
    assert.equal(await armed.result, 0, armed.output.join('\n'));
    const receipt = JSON.parse(readFileSync(job.receipt, 'utf8'));
    assert.equal(receipt.head, ARM_HEAD);
    assert.deepEqual(receipt.holder, { pid: 4101, start: '101' });
  } finally {
    holder.release();
    await holder.result;
  }
  assert.equal(await holder.result, 0, holder.output.join('\n'));
});

// new behaviour
test('1108 delivery refuses a pull request reopened after settlement', async (t) => {
  if (process.platform !== 'linux') return t.skip('requires the Linux delivery lane');
  let priorPull = CLOSED_PULL;
  const priorReads = /** @type {string[]} */ ([]);
  const job = laneJob(t, { processTable: new Map([[4101, '101']]), beforePriorRead: () => {
    const reply = priorPull;
    priorReads.push(reply.state);
    // Return CLOSED synchronously, then reopen before the asynchronous settlement can complete.
    if (reply === CLOSED_PULL) queueMicrotask(() => { priorPull = OPEN_PULL; });
    return reply;
  } });
  const original = seedPriorReceipt(job);
  const holder = job.hold();
  try {
    const published = await Promise.race([holder.held.then(() => true), holder.result.then(() => false)]);
    assert.equal(priorReads[0], 'CLOSED');
    assert.equal(priorPull.state, 'OPEN');
    const readiness = job.run({ mode: 'ready', seconds: 0 });
    assert.equal(await readiness.result, 1,
      `previous pull reads: ${priorReads.join(', ')}; current state: ${priorPull.state}\n${readiness.output.join('\n')}`);
    assert.equal(published, false, holder.output.join('\n'));
    assert.equal(await holder.result, 1, holder.output.join('\n'));
    assert.match(holder.output.at(-1) ?? '', /previous pull request/i);
    assert.ok(priorReads.includes('OPEN'), 'delivery read the reopened pull request');
    assert.equal(existsSync(job.ready), false, 'a refusal publishes no readiness');
    assert.deepEqual(readFileSync(job.receipt), original, 'a refusal preserves the active receipt bytes');
    assert.deepEqual(archivedReceipts(job.receiptFolder), [], 'a refusal makes no archive');
  } finally {
    holder.release();
    await holder.result;
  }
});

// new behaviour
test('1108 delivery retires a record held by an exited unreaped Linux process', async (t) => {
  if (process.platform !== 'linux') return t.skip('requires Linux /proc to verify an unreaped process');
  const parent = spawn(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    import { once } from 'node:events';
    import { readSync, writeSync } from 'node:fs';
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    const exited = once(child, 'exit');
    writeSync(1, String(child.pid));
    // Blocking the event loop keeps Node from reaping the child until the test closes the pipe.
    readSync(0, Buffer.alloc(1));
    await exited;
  `], { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(parent, 'close');
  try {
    const deadline = AbortSignal.timeout(5000);
    const [chunk] = await Promise.race([
      once(parent.stdout, 'data', { signal: deadline }),
      closed.then(([code, signal]) => { throw new Error(`fixture parent exited with ${code ?? signal} before reporting its child`); }),
    ]);
    const pid = Number(String(chunk));
    assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== 4101, 'the fixture reports a distinct child PID');
    const statusPath = `/proc/${pid}/status`;
    const zombieState = /^State:\s+Z\b/m;
    let status = readFileSync(statusPath, 'utf8');
    while (!zombieState.test(status) && !deadline.aborted) {
      await delay(10);
      status = readFileSync(statusPath, 'utf8');
    }
    assert.match(status, zombieState, 'the child exited while its parent was blocked');
    assert.match(status, new RegExp(`^PPid:\\s+${parent.pid}$`, 'm'), 'the fixture parent has not reaped its child');
    assert.equal(process.kill(pid, 0), true, 'signal zero succeeds for the exited child');
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    assert.match(start, /^\d+$/, 'the holder start comes from the native process table');

    const job = laneJob(t, { processTable: new Map([[4101, '101']]), priorPull: MERGED_PULL });
    const original = seedPriorReceipt(job, { pid, start });
    const holder = job.hold({
      readProcessStart: (target) => target === 4101 ? '101' : deliveryProcessStart(target),
      signalProcess: process.kill,
    });
    try {
      const published = await Promise.race([holder.held.then(() => true), holder.result.then(() => false)]);
      assert.equal(published, true, `Linux confirmed PID ${pid} was in state Z with successful signal zero.\n${holder.output.join('\n')}`);
      const readiness = job.run({ mode: 'ready', seconds: 0 });
      assert.equal(await readiness.result, 0, readiness.output.join('\n'));
      assert.equal(existsSync(job.receipt), false, 'the active receipt is retired before readiness');
      const archives = archivedReceipts(job.receiptFolder);
      assert.equal(archives.length, 1, 'readiness requires one preserved receipt archive');
      assert.deepEqual(readFileSync(archives[0]), original, 'the archive keeps the exact receipt bytes');
    } finally {
      holder.release();
      await holder.result;
    }
    assert.equal(await holder.result, 0, holder.output.join('\n'));
  } finally {
    parent.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0, 'the fixture parent reaps the child after the pipe closes');
  }
});
