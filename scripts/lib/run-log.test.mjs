// run-log.test.mjs — scripts/run-log.mjs writes what actually happened.
//
// The log line is what a pull request body quotes as machine-written evidence, so the three
// outcomes must be distinguishable: a real exit code, a signal, and a command that never started.
// Mutation: collapse the spawn-failure branch back to `exit 1` and the third case goes red.
// Each receipt also records the commit, the working-tree state and a fingerprint of the uncommitted changes (diff=); an unknown state never reads as clean.
// Resolution of bare npm/npx runs with the platform set to win32, so removing it turns the npm/npx subtest red on every platform.
// As the shim does, a CLI under the global prefix npm-prefix.js prints wins; always use the CLI beside the shim and the prefix subtest goes red.
// Each run gets its own temporary folder, removed afterwards and counted in the receipt's temp= field. The run-folder
// cases point the parent temporary folder at a fresh folder no other process writes, so an entry there is the run's own.
// A plain `node --test` run also records its totals and each test that did not pass in tests=; a failure's code and
// first message line go only to the reasons line after the receipt, and an outcome report that fails any check reads unread.
// Most subtests call `main` in-process; command-line cases keep Git off PATH unless the claim needs real repository state. Receipt applicability and fingerprint cases use real Git to observe commits, status and file content.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs, { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, realpathSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { main, parseReceipt } from '../run-log.mjs';
import { withoutHostNpm } from './posix-shell.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../run-log.mjs');
// A host that picks its own reporter, as the installed-copy suite does, would turn off the reporter these tests prove;
// Windows reads any spelling of NODE_OPTIONS, so every spelling goes.
const TEST_ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'NODE_OPTIONS'));
delete TEST_ENV.RUN_LOG_RERUN_REASON;
delete TEST_ENV.RUN_LOG_TEMP;
const NO_POSIX_SIGNALS = process.platform === 'win32' && 'POSIX signals and /bin/sh do not exist on Windows; a killed child exits 1 there';

function withDir(fn) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'run-log-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withRepo(fn) {
  withDir((repo) => {
    spawnSync('git', ['init', '-q', '-b', 'job/42'], { cwd: repo });
    fn(repo);
  });
}

function run(repo, args, { env = TEST_ENV } = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: 'utf8', env });
}

// The spawn result of a program that does not exist: Git off PATH, or a command that cannot be started.
function notFound() {
  return { error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) };
}

// A spawnSync stand-in for `main`: `git` answers every Git call (node's own spawnSync gives real Git) and `child`
// answers everything else. `calls` records each call's file, arguments and options.
/** @typedef {(file: string, args: string[], options?: object) => { status?: number | null, signal?: string | null, error?: Error, stdout?: string | Buffer, stderr?: string | Buffer }} SpawnStub */
/** @param {{ git?: SpawnStub, child?: SpawnStub }} [stubs] */
function fakeSpawn({ git = notFound, child = () => ({ status: 0 }) } = {}) {
  /** @type {{ file: string, args: string[], options?: object }[]} */
  const calls = [];
  const spawn = (file, args, options) => {
    calls.push({ file, args, options });
    return file === 'git' ? git(file, args, options) : child(file, args, options);
  };
  return { spawnSync: spawn, calls };
}

// A Git that answers the four questions run-log asks from the current `state()`: `head` is a commit or null (unborn), `status` is porcelain output.
function fakeGit(state) {
  return (file, args, options) => {
    const { head, status } = state();
    const [verb, flag] = args;
    if (verb === 'branch') return { status: 0, stdout: 'job/42\n' };
    if (verb === 'rev-parse' && flag === '--show-toplevel') return { status: 0, stdout: options.cwd };
    if (verb === 'rev-parse' && flag === '--verify') return head === null ? { status: 128 } : { status: 0, stdout: `${head}\n` };
    if (verb === 'status') return { status: 0, stdout: status };
    throw new Error(`unexpected git call: ${args.join(' ')}`);
  };
}

// Runs `main` in-process against the given dependencies, collecting what it prints instead of printing it.
function runMain(dir, args, dependencies = {}) {
  let stdout = '';
  let stderr = '';
  const output = {
    log: (message) => { stdout += `${message}\n`; },
    error: (message) => { stderr += `${message}\n`; },
  };
  const { exitCode, signal } = main(args, { spawnSync: fakeSpawn().spawnSync, env: withoutHostNpm(TEST_ENV), cwd: dir, output, ...dependencies });
  return { exitCode, signal, stdout, stderr };
}

// The file and arguments of every call that is not Git.
function started(calls) {
  return calls.filter(({ file }) => file !== 'git').map(({ file, args }) => [file, args]);
}

function npmBin(dir, file) {
  return join(dir, 'node_modules', 'npm', 'bin', file);
}

// A fake npm install: npm.cmd and npx.cmd, with their CLI scripts and npm-prefix.js beside them when asked. Only the files' existence matters.
function withFakeNpm(fn, { cli = true, prefixScript = false } = {}) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'run-log-npm-'));
  try {
    mkdirSync(npmBin(dir, ''), { recursive: true });
    if (prefixScript) writeFileSync(npmBin(dir, 'npm-prefix.js'), '');
    for (const tool of ['npm', 'npx']) {
      writeFileSync(join(dir, `${tool}.cmd`), '');
      if (cli) writeFileSync(npmBin(dir, `${tool}-cli.js`), '');
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A fake global prefix; its npm and npx CLI scripts, when present, are empty files.
function withFakePrefix(fn, { cli = true } = {}) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'run-log-prefix-'));
  try {
    mkdirSync(npmBin(dir, ''), { recursive: true });
    if (cli) for (const tool of ['npm', 'npx']) writeFileSync(npmBin(dir, `${tool}-cli.js`), '');
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The child answers for a fake npm: the prefix query prints a junk line and then `prefix`, as npm-prefix.js's last line is the prefix; any other child exits `status`.
function prefixAnswer(prefixJs, prefix, status) {
  return (file, args) => (args[0] === prefixJs ? { status: 0, stdout: `junk\n${prefix}\n` } : { status });
}

// PATH replaced whatever its case, since Windows environment names are case-insensitive.
function envWithPath(path, extra = {}) {
  const env = Object.fromEntries(Object.entries(TEST_ENV).filter(([key]) => key.toUpperCase() !== 'PATH'));
  return { ...env, ...extra, PATH: path };
}

// Outside a repository run-log names the log detached.md.
function detachedReceipt(dir) {
  return receiptFields(readFileSync(join(dir, '.claude', 'worklog', 'detached.md'), 'utf8').trimEnd().split('\n').at(-1));
}

const IDENTITY = ['-c', 'user.name=run-log-test', '-c', 'user.email=run-log@example.invalid'];

function commit(repo) {
  const r = spawnSync('git', [...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

function head(repo) {
  return spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
}

function git(repo, ...args) {
  const r = spawnSync('git', [...IDENTITY, ...args], { cwd: repo, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

// A commit holding one tracked file, and a .gitignore for .claude/ so the receipts the runs write are not part of the tree, as in the real repository.
function seed(repo) {
  writeFileSync(join(repo, '.gitignore'), '.claude/\n');
  writeFileSync(join(repo, 'tracked.txt'), 'committed\n');
  git(repo, 'add', '.gitignore', 'tracked.txt');
  git(repo, 'commit', '-q', '-m', 'seed');
}

// One more run of a passing command against the repository's real Git; returns the receipt line it appended. `child` runs in place of the command.
function runReal(repo, label, child) {
  const r = runMain(repo, [label, '--', process.execPath, '-e', 'process.exit(0)'], {
    spawnSync: fakeSpawn({ git: spawnSync, child }).spawnSync,
  });
  assert.equal(r.exitCode, 0, r.stderr);
  const line = logLines(repo).at(-1);
  assert.ok(line, 'the run wrote no receipt line');
  return line;
}

const HEX16 = /^[0-9a-f]{16}$/;

// The fingerprint a receipt line ends with.
function diffOf(line) {
  const match = line.match(/ tree=\w+ diff=(\S+)$/);
  assert.ok(match, `the receipt must end with a diff= field: ${line}`);
  return match[1];
}

function logLines(repo, file = 'job_42.md') {
  const lines = readFileSync(join(repo, '.claude', 'worklog', file), 'utf8').trim().split('\n');
  lines.forEach(receiptFields);
  return lines;
}

// Every stored receipt must retain complete timing, including unsuccessful child outcomes.
function receiptFields(line) {
  const match = line.match(/^- ([^ ]+) \| (.*?) \| `([^`]*)` \| (.*?) \| completed=([^ ]+) \| elapsedMs=(\d+(?:\.\d+)?) \| rerunReason=`([^`]*)` \| (?:temp=(\S+) \| )?(?:tests=(?:unread|`[^`]*`) \| )?(?:scope=(?:root|unknown) \| )?(head=.* tree=.*)$/);
  assert.ok(match, line);
  const [, started, label, argv, outcome, completed, elapsedMs, reason, temp, state] = match;
  for (const timestamp of [started, completed]) {
    assert.equal(new Date(timestamp).toISOString(), timestamp, 'timestamps must be canonical UTC');
  }
  return { started, label, command: JSON.parse(argv), outcome, completed, elapsedMs: Number(elapsedMs), rerunReason: JSON.parse(reason), temp, state };
}

// Both clocks start fixed and move only when told. Each attempted Git call, even one that fails to start, advances them by a distinct, excluded amount.
function fakeClock() {
  let tick = 1000000000n;
  let utc = Date.parse('2026-09-26T10:00:00.000Z');
  return {
    now: () => new Date(utc),
    hrtime: () => tick,
    afterGit() {
      tick += 1000000000n;
      utc += 1000;
    },
    afterChild() {
      tick += 137500000n;
      utc += 2000;
    },
  };
}

test('command receipt contract', async (t) => {
  await t.test('monotonic child duration and UTC boundaries exclude Git snapshots for every outcome', () => {
    withDir((dir) => {
      const nodeExit = (code) => [process.execPath, '-e', `process.exit(${code})`];
      const cases = [
        { command: nodeExit(0), result: { status: 0 }, exitCode: 0, signal: undefined, outcome: 'exit 0' },
        { command: nodeExit(3), result: { status: 3 }, exitCode: 3, signal: undefined, outcome: 'exit 3' },
        { command: [process.execPath, '-e', 'process.kill(process.pid, "SIGKILL")'], result: { status: null, signal: 'SIGKILL' }, exitCode: undefined, signal: 'SIGKILL', outcome: 'killed by SIGKILL' },
        { command: ['definitely-not-a-command-xyz'], result: notFound(), exitCode: 127, signal: undefined, outcome: 'spawn failed (ENOENT)' },
      ];
      for (const { command, result, exitCode, signal, outcome } of cases) {
        const clock = fakeClock();
        const { spawnSync: spawn } = fakeSpawn({
          git: () => {
            clock.afterGit();
            return notFound();
          },
          child: () => {
            clock.afterChild();
            return result;
          },
        });
        const r = runMain(dir, ['deterministic clock', '--', ...command], { spawnSync: spawn, now: clock.now, hrtime: clock.hrtime });
        assert.equal(r.exitCode, exitCode, r.stderr);
        assert.equal(r.signal, signal);
        const receipt = receiptFields(logLines(dir, 'detached.md').at(-1));
        assert.deepEqual(receipt.command, command);
        assert.equal(receipt.outcome, outcome);
        assert.equal(receipt.elapsedMs, 137.5, 'the child advances 137.5 milliseconds; each Git call advances a separate second');
        assert.equal(new Date(receipt.completed).getTime() - new Date(receipt.started).getTime(), 2000, 'only the child advances UTC by two seconds');
        assert.equal(receipt.rerunReason, null, 'absent context must not imply a first run');
      }
    });
  });

  await t.test('receipt timestamps are the real UTC time around the run', () => {
    withDir((dir) => {
      const before = Date.now();
      const r = runMain(dir, ['real UTC observer', '--', process.execPath, '-e', 'process.exit(0)']);
      const after = Date.now();
      assert.equal(r.exitCode, 0, r.stderr);
      const receipt = receiptFields(logLines(dir, 'detached.md')[0]);
      assert.ok(before <= Date.parse(receipt.started), 'the start must not precede the run');
      assert.ok(Date.parse(receipt.started) <= Date.parse(receipt.completed));
      assert.ok(Date.parse(receipt.completed) <= after, 'the completion must not follow the run');
    });
  });

  await t.test('explicit rerun context round-trips exactly without Markdown or control injection', () => {
    withDir((dir) => {
      for (const [index, reason] of ['  Changed the assertion  ', 'line\nbreak\r\t` | <tag>&\b\x1f\x7f\u0085\u2028\u2029'].entries()) {
        const r = runMain(dir, ['explicit rerun', '--', process.execPath, '-e', 'process.exit(0)'], {
          env: { ...TEST_ENV, RUN_LOG_RERUN_REASON: reason },
        });
        assert.equal(r.exitCode, 0, r.stderr);
        const lines = logLines(dir, 'detached.md');
        const line = lines.at(-1);
        assert.ok(line, 'the invocation wrote no receipt line');
        assert.equal(lines.length, index + 1, 'each invocation adds exactly one receipt line');
        assert.equal([...line.matchAll(/`/g)].length, 4, 'only the command and reason delimiters remain');
        const reasonMatch = line.match(/\| rerunReason=`([^`]*)` \|/);
        assert.ok(reasonMatch, 'the receipt line has no rerunReason field');
        const field = reasonMatch[1];
        assert.doesNotMatch(field, /[|<>&\u007f-\u009f\u2028\u2029]/);
        assert.equal(receiptFields(line).rerunReason, reason);
      }
    });
  });

  await t.test('blank rerun context is a usage error before any child or receipt is created', () => {
    withDir((dir) => {
      for (const reason of ['', ' \t\r\n']) {
        const { spawnSync: spawn, calls } = fakeSpawn();
        const r = runMain(dir, ['invalid rerun', '--', process.execPath, '-e', 'process.exit(0)'], {
          spawnSync: spawn,
          env: { ...TEST_ENV, RUN_LOG_RERUN_REASON: reason },
        });
        assert.equal(r.exitCode, 2, r.stderr);
        assert.match(r.stderr, /RUN_LOG_RERUN_REASON must be nonblank/);
        assert.deepEqual(calls, [], 'nothing may be started, not even Git');
        assert.throws(() => logLines(dir, 'detached.md'), /ENOENT/);
      }
    });
  });

  await t.test('a passing and a failing command are logged with their real exit codes and propagated', () => {
    withDir((dir) => {
      const env = envWithPath(dir);
      const ok = run(dir, ['focused test', '--', process.execPath, '-e', 'process.exit(0)'], { env });
      assert.equal(ok.status, 0, ok.stderr);
      const red = run(dir, ['mutation red', '--', process.execPath, '-e', 'process.exit(3)'], { env });
      assert.equal(red.status, 3, red.stderr);
      const lines = logLines(dir, 'detached.md');
      assert.equal(lines.length, 2);
      assert.equal(ok.stdout.trimEnd(), lines[0], 'the command line prints the receipt it wrote');
      assert.equal(red.stdout.trimEnd(), lines[1], 'the command line prints the receipt it wrote');
      const passing = lines[0].match(/^- \d{4}-\d{2}-\d{2}T[^ ]+ \| focused test \| `([^`]*)` \| exit 0 \| .* \| head=unknown tree=unknown diff=unknown$/);
      assert.ok(passing, 'the passing receipt must retain its timestamp, label, command field, and exit code');
      assert.deepEqual(JSON.parse(passing[1]), [process.execPath, '-e', 'process.exit(0)']);
      assert.match(lines[1], /\| mutation red \| .* \| exit 3 \| .* \| head=unknown tree=unknown diff=unknown$/);
    });
  });

  await t.test('bare npm and npx start npm\'s CLI, propagate its exit code, and record the command as written', () => {
    withDir((dir) => {
      withFakeNpm((npmDir) => {
        for (const command of [['npm', 'run', 'lint'], ['npx', '--version']]) {
          const { spawnSync: spawn, calls } = fakeSpawn({ child: () => ({ status: 7 }) });
          const r = runMain(dir, ['package manager', '--', ...command], { spawnSync: spawn, env: envWithPath(npmDir), platform: 'win32' });
          assert.equal(r.exitCode, 7, r.stderr);
          assert.deepEqual(started(calls), [[process.execPath, [npmBin(npmDir, `${command[0]}-cli.js`), ...command.slice(1)]]]);
          const receipt = detachedReceipt(dir);
          assert.deepEqual(receipt.command, command);
          assert.equal(receipt.outcome, 'exit 7');
          assert.equal(receipt.state, 'head=unknown tree=unknown diff=unknown');
        }
        const { spawnSync: spawn, calls } = fakeSpawn({ child: () => ({ status: 7 }) });
        const r = runMain(dir, ['package manager', '--', 'npm', 'run', 'lint'], { spawnSync: spawn, env: envWithPath(npmDir), platform: 'linux' });
        assert.equal(r.exitCode, 7, r.stderr);
        assert.deepEqual(started(calls), [['npm', ['run', 'lint']]], 'off Windows the command is spawned unchanged');
      });
    });
  });

  await t.test('importing run-log from a standard-input entry runs nothing and does not throw', async () => {
    const entry = process.argv[1];
    process.argv[1] = '-';
    try {
      const imported = await import(`${pathToFileURL(SCRIPT).href}?stdin-entry`);
      assert.equal(typeof imported.main, 'function');
    } finally {
      process.argv[1] = entry;
    }
  });

  await t.test('main defaults to this process\'s monotonic clock, environment and platform', () => {
    withDir((dir) => {
      withFakeNpm((npmDir) => {
        const hrtimeBigint = process.hrtime.bigint;
        const platform = Object.getOwnPropertyDescriptor(process, 'platform');
        assert.ok(platform, 'process.platform has no property descriptor');
        const savedEnv = { PATH: process.env.PATH, RUN_LOG_RERUN_REASON: process.env.RUN_LOG_RERUN_REASON };
        const ticks = [1000000000n, 1137500000n];
        process.hrtime.bigint = () => (ticks.length > 1 ? /** @type {bigint} */ (ticks.shift()) : ticks[0]);
        Object.defineProperty(process, 'platform', { value: 'win32' });
        process.env.PATH = npmDir;
        process.env.RUN_LOG_RERUN_REASON = 'default env';
        try {
          const { spawnSync: spawn, calls } = fakeSpawn({ child: () => ({ status: 7 }) });
          const output = { log: () => {}, error: () => {} };
          const { exitCode } = main(['defaults', '--', 'npm', 'run', 'lint'], { spawnSync: spawn, cwd: dir, output });
          assert.equal(exitCode, 7);
          assert.deepEqual(started(calls), [[process.execPath, [npmBin(npmDir, 'npm-cli.js'), 'run', 'lint']]]);
          const receipt = detachedReceipt(dir);
          assert.equal(receipt.rerunReason, 'default env');
          assert.equal(receipt.elapsedMs, 137.5);
        } finally {
          process.hrtime.bigint = hrtimeBigint;
          Object.defineProperty(process, 'platform', platform);
          for (const [name, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
        }
      });
    });
  });

  await t.test('bare npm and npx start the CLI under the global prefix when it exists, as the shim does', () => {
    withDir((dir) => {
      withFakePrefix((prefix) => {
        withFakeNpm((npmDir) => {
          const prefixJs = npmBin(npmDir, 'npm-prefix.js');
          for (const command of [['npm', 'run', 'lint'], ['npx', '--version']]) {
            const { spawnSync: spawn, calls } = fakeSpawn({ child: prefixAnswer(prefixJs, prefix, 9) });
            const r = runMain(dir, ['prefix cli', '--', ...command], { spawnSync: spawn, env: envWithPath(npmDir), platform: 'win32' });
            assert.equal(r.exitCode, 9, r.stderr);
            assert.deepEqual(started(calls), [
              [process.execPath, [prefixJs]],
              [process.execPath, [npmBin(prefix, `${command[0]}-cli.js`), ...command.slice(1)]],
            ]);
            const receipt = detachedReceipt(dir);
            assert.deepEqual(receipt.command, command);
            assert.equal(receipt.outcome, 'exit 9');
          }
        }, { prefixScript: true });
      });
    });
  });

  await t.test('a global prefix without an npm CLI leaves npm on the CLI beside the shim', () => {
    withDir((dir) => {
      withFakePrefix((prefix) => {
        withFakeNpm((npmDir) => {
          const prefixJs = npmBin(npmDir, 'npm-prefix.js');
          const { spawnSync: spawn, calls } = fakeSpawn({ child: prefixAnswer(prefixJs, prefix, 7) });
          const r = runMain(dir, ['prefix without cli', '--', 'npm', 'run', 'lint'], { spawnSync: spawn, env: envWithPath(npmDir), platform: 'win32' });
          assert.equal(r.exitCode, 7, r.stderr);
          assert.deepEqual(started(calls), [
            [process.execPath, [prefixJs]],
            [process.execPath, [npmBin(npmDir, 'npm-cli.js'), 'run', 'lint']],
          ]);
          assert.equal(detachedReceipt(dir).outcome, 'exit 7');
        }, { prefixScript: true });
      }, { cli: false });
    });
  });

  await t.test('npm with an npm.cmd but no npm CLI beside it is still a spawn failure', () => {
    withDir((dir) => {
      withFakeNpm((npmDir) => {
        const { spawnSync: spawn, calls } = fakeSpawn({ child: notFound });
        const r = runMain(dir, ['no npm cli', '--', 'npm', 'run', 'lint'], { spawnSync: spawn, env: envWithPath(npmDir), platform: 'win32' });
        assert.equal(r.exitCode, 127, r.stderr);
        assert.deepEqual(started(calls), [['npm', ['run', 'lint']]]);
        const receipt = detachedReceipt(dir);
        assert.equal(receipt.outcome, 'spawn failed (ENOENT)');
        assert.deepEqual(receipt.command, ['npm', 'run', 'lint']);
      }, { cli: false });
    });
  });

  await t.test('a command that cannot be started is logged as a spawn failure, never as a red run', () => {
    withDir((dir) => {
      const r = run(dir, ['typo', '--', 'definitely-not-a-command-xyz', '--flag'], { env: envWithPath(dir) });
      assert.equal(r.status, 127);
      const [line] = logLines(dir, 'detached.md');
      const failed = line.match(/\| typo \| `([^`]*)` \| spawn failed \(ENOENT\) \| .* \| head=unknown tree=unknown diff=unknown$/);
      assert.ok(failed, 'the receipt must retain its label, command field, and ENOENT outcome');
      assert.deepEqual(JSON.parse(failed[1]), ['definitely-not-a-command-xyz', '--flag']);
      assert.doesNotMatch(line, /exit 1/);
    });
  });

  await t.test('a start through a symlinked directory still runs and logs', {
    skip: process.platform === 'win32' && 'directory symlinks need elevated rights on Windows',
  }, () => {
    withDir((dir) => {
      const link = join(dir, 'linked-scripts');
      symlinkSync(dirname(SCRIPT), link, 'dir');
      const r = spawnSync(process.execPath, [join(link, 'run-log.mjs'), 'typo', '--', 'definitely-not-a-command-xyz'], {
        cwd: dir,
        encoding: 'utf8',
        env: envWithPath(dir),
      });
      assert.equal(r.status, 127, r.stderr);
      const lines = logLines(dir, 'detached.md');
      assert.equal(lines.length, 1);
      assert.equal(receiptFields(lines[0]).outcome, 'spawn failed (ENOENT)');
    });
  });

  await t.test('a child signal is logged and re-raised with shell status 137', { skip: NO_POSIX_SIGNALS }, () => {
    withDir((dir) => {
      const result = spawnSync('/bin/sh', [
        '-c',
        '"$1" "$2" signal -- "$1" -e \'process.kill(process.pid, "SIGKILL")\'; exit $?',
        'run-log-test',
        process.execPath,
        SCRIPT,
      ], { cwd: dir, encoding: 'utf8', env: envWithPath(dir) });
      assert.equal(result.status, 137, result.stderr);
      const [line] = logLines(dir, 'detached.md');
      assert.match(line, /\| signal \| .* \| killed by SIGKILL \| .* \| head=unknown tree=unknown diff=unknown$/);
    });
  });

  // The child is a shell, not Node: Node ignores its own SIGPIPE, so a Node child could never be killed by it.
  await t.test('a child SIGPIPE, which Node ignores, is logged and exits with shell status 141', { skip: NO_POSIX_SIGNALS }, () => {
    withDir((dir) => {
      const result = spawnSync('/bin/sh', [
        '-c',
        '"$1" "$2" signal -- /bin/sh -c \'kill -PIPE $$\'; exit $?',
        'run-log-test',
        process.execPath,
        SCRIPT,
      ], { cwd: dir, encoding: 'utf8', env: envWithPath(dir) });
      assert.equal(result.status, 141, result.stderr);
      const [line] = logLines(dir, 'detached.md');
      assert.match(line, /\| signal \| .* \| killed by SIGPIPE \| .* \| head=unknown tree=unknown diff=unknown$/);
    });
  });

  await t.test('receipt preserves exact argument boundaries and Markdown safety', () => {
    withDir((dir) => {
      const command = [
        process.execPath,
        '-e',
        'process.exit(0)',
        'one argument',
        'back`tick',
        'line\nbreak',
        'pipe|value',
        '<tag>&',
        'controls\x7f\u0085\u2028\u2029',
      ];

      const result = runMain(dir, ['receipt safety', '--', ...command]);
      assert.equal(result.exitCode, 0, result.stderr);

      const receipt = readFileSync(join(dir, '.claude', 'worklog', 'detached.md'), 'utf8').trimEnd();
      assert.equal(receipt.split('\n').length, 1, 'the receipt must remain on one Markdown line');
      assert.equal([...receipt.matchAll(/`/g)].length, 4, 'the command and reason fields must have only their delimiters');
      const field = receipt.match(/\| receipt safety \| `([^`]*)` \| exit 0 \| .* \| head=unknown tree=unknown diff=unknown$/);
      assert.ok(field, 'the receipt must contain one inline-code command field');
      assert.doesNotMatch(field[1], /[|<>&\u007f-\u009f\u2028\u2029]/);
      assert.deepEqual(JSON.parse(field[1]), command, 'the receipt must preserve the exact argument vector');
    });
  });

  await t.test('a receipt-write failure cannot replace the child exit result', () => {
    withDir((dir) => {
      writeFileSync(join(dir, '.claude'), 'blocks the receipt directory');
      const red = runMain(dir, ['red without receipt', '--', process.execPath, '-e', 'process.exit(3)'], {
        spawnSync: fakeSpawn({ child: () => ({ status: 3 }) }).spawnSync,
      });
      assert.equal(red.exitCode, 3, red.stderr);
      assert.match(red.stderr, /run-log: could not write receipt/);
    });
  });

  await t.test('a receipt-write failure cannot replace the child signal result', () => {
    withDir((dir) => {
      writeFileSync(join(dir, '.claude'), 'blocks the receipt directory');
      const signalled = runMain(dir, ['signal-without-receipt', '--', process.execPath, '-e', 'process.kill(process.pid, "SIGKILL")'], {
        spawnSync: fakeSpawn({ child: () => ({ status: null, signal: 'SIGKILL' }) }).spawnSync,
      });
      assert.equal(signalled.signal, 'SIGKILL', signalled.stderr);
      assert.equal(signalled.exitCode, undefined);
      assert.match(signalled.stderr, /run-log: could not write receipt/);
    });
  });

  await t.test('a successful child is incomplete evidence when its receipt cannot be written', () => {
    withDir((dir) => {
      writeFileSync(join(dir, '.claude'), 'blocks the receipt directory');

      const result = runMain(dir, [
        'green without receipt',
        '--',
        process.execPath,
        '-e',
        'process.exit(0)',
      ]);

      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /run-log: could not write receipt/);
      assert.equal(readFileSync(join(dir, '.claude'), 'utf8'), 'blocks the receipt directory');
    });
  });

  await t.test('a missing label or command is a usage error and writes nothing', () => {
    withDir((dir) => {
      const { spawnSync: spawn, calls } = fakeSpawn();
      for (const args of [['--', 'true'], ['label', '--'], ['label', 'true'], ['label', '--', '']]) {
        const r = runMain(dir, args, { spawnSync: spawn });
        assert.equal(r.exitCode, 2);
        assert.match(r.stderr, /usage: node scripts\/run-log\.mjs/);
      }
      assert.deepEqual(calls, [], 'nothing may be started, not even Git');
      assert.throws(() => logLines(dir, 'detached.md'), /ENOENT/);
      // An empty command name is refused before any run folder is made.
      const parent = join(dir, 'temp');
      mkdirSync(parent);
      const r = run(dir, ['label', '--', ''], { env: envWithTemp(dir, parent) });
      assert.equal(r.status, 2, r.stderr);
      assert.deepEqual(readdirSync(parent), []);
    });
  });

  await t.test('a clean committed tree is recorded with its commit, tree=clean and diff=none', () => {
    withRepo((repo) => {
      commit(repo);
      const r = runMain(repo, ['clean', '--', process.execPath, '-e', 'process.exit(0)'], {
        spawnSync: fakeSpawn({ git: spawnSync }).spawnSync,
      });
      assert.equal(r.exitCode, 0, r.stderr);
      const [line] = logLines(repo);
      const state = line.match(/\| exit 0 \| .* \| head=([0-9a-f]{40}) tree=clean diff=none$/);
      assert.ok(state, line);
      assert.equal(state[1], head(repo));
    });
  });

  await t.test('an untracked file makes the recorded tree dirty even when git hides untracked files', () => {
    withRepo((repo) => {
      commit(repo);
      assert.equal(spawnSync('git', ['config', 'status.showUntrackedFiles', 'no'], { cwd: repo }).status, 0);
      writeFileSync(join(repo, 'scratch.txt'), 'untracked');
      const r = runMain(repo, ['untracked hidden', '--', process.execPath, '-e', 'process.exit(0)'], {
        spawnSync: fakeSpawn({ git: spawnSync }).spawnSync,
      });
      assert.equal(r.exitCode, 0, r.stderr);
      const [line] = logLines(repo);
      assert.equal(receiptFields(line).outcome, 'exit 0');
      assert.match(line, new RegExp(`\\| head=${head(repo)} tree=dirty diff=[0-9a-f]{16}$`));
    });
  });

  await t.test('an unborn HEAD is recorded as unknown and never as a clean tree', () => {
    withDir((dir) => {
      const r = runMain(dir, ['unborn', '--', process.execPath, '-e', 'process.exit(0)'], {
        spawnSync: fakeSpawn({ git: fakeGit(() => ({ head: null, status: '' })) }).spawnSync,
      });
      assert.equal(r.exitCode, 0, r.stderr);
      const [line] = logLines(dir);
      assert.equal(receiptFields(line).outcome, 'exit 0');
      assert.ok(line.endsWith('| head=unknown tree=unknown diff=unknown'), line);
      assert.ok(!line.includes('tree=clean'), line);
    });
  });

  await t.test('a commit and a new file made during the run are recorded as a head change, a dirty tree and a diff change', () => {
    withRepo((repo) => {
      seed(repo);
      writeFileSync(join(repo, 'tracked.txt'), 'edited before the run\n');
      const before = head(repo);
      const line = runReal(repo, 'changed', () => {
        writeFileSync(join(repo, 'made.txt'), 'made during the run\n');
        git(repo, 'commit', '-q', '--allow-empty', '-m', 'during the run');
        return { status: 0 };
      });
      const after = head(repo);
      assert.notEqual(after, before);
      assert.equal(receiptFields(line).outcome, 'exit 0');
      assert.match(line, new RegExp(`\\| head=${before}->${after} tree=dirty diff=[0-9a-f]{16}->[0-9a-f]{16}$`));
    });
  });

  await t.test('a missing git binary is recorded as unknown state without changing the exit status', () => {
    withDir((dir) => {
      const r = runMain(dir, ['no git', '--', process.execPath, '-e', 'process.exit(0)']);
      assert.equal(r.exitCode, 0, r.stderr);
      assert.equal(r.stderr, '');
      const receipt = readFileSync(join(dir, '.claude', 'worklog', 'detached.md'), 'utf8').trimEnd();
      assert.equal(receiptFields(receipt).outcome, 'exit 0');
      assert.ok(receipt.endsWith('| head=unknown tree=unknown diff=unknown'), receipt);
    });
  });

  await t.test('two runs over the same uncommitted change record the same diff, 16 hex characters', () => {
    withRepo((repo) => {
      seed(repo);
      writeFileSync(join(repo, 'tracked.txt'), 'edited\n');
      const first = diffOf(runReal(repo, 'first'));
      const second = diffOf(runReal(repo, 'second'));
      assert.match(first, HEX16);
      assert.equal(second, first);
    });
  });

  await t.test('a further edit changes the diff, a dirty tree differs from a clean one, and restoring the file reads none again', () => {
    withRepo((repo) => {
      seed(repo);
      const clean = diffOf(runReal(repo, 'clean'));
      writeFileSync(join(repo, 'tracked.txt'), 'edited once\n');
      const once = diffOf(runReal(repo, 'once'));
      writeFileSync(join(repo, 'tracked.txt'), 'edited twice\n');
      const twice = diffOf(runReal(repo, 'twice'));
      writeFileSync(join(repo, 'tracked.txt'), 'committed\n');
      const restored = diffOf(runReal(repo, 'restored'));
      assert.equal(clean, 'none');
      assert.match(once, HEX16);
      assert.match(twice, HEX16);
      assert.notEqual(once, twice, 'a different edit must give a different diff');
      assert.notEqual(once, clean, 'a dirty tree must not fingerprint like a clean one');
      assert.equal(restored, 'none', 'content equal to HEAD leaves nothing uncommitted');
    });
  });

  await t.test('an untracked file counts by its content, not its modification time, even when git hides untracked files', () => {
    for (const hidden of [false, true]) {
      withRepo((repo) => {
        seed(repo);
        if (hidden) git(repo, 'config', 'status.showUntrackedFiles', 'no');
        const file = join(repo, 'scratch.txt');
        const clean = diffOf(runReal(repo, 'before the file'));
        writeFileSync(file, 'one\n');
        const added = diffOf(runReal(repo, 'added'));
        writeFileSync(file, 'two\n');
        const changed = diffOf(runReal(repo, 'changed'));
        writeFileSync(file, 'two\n');
        utimesSync(file, new Date('2001-01-01T00:00:00Z'), new Date('2001-01-01T00:00:00Z'));
        const touched = diffOf(runReal(repo, 'touched'));
        assert.equal(clean, 'none');
        assert.match(added, HEX16, `hidden=${hidden}`);
        assert.match(changed, HEX16, `hidden=${hidden}`);
        assert.notEqual(added, changed, `a new content must give a new diff (hidden=${hidden})`);
        assert.equal(touched, changed, `only the modification time changed (hidden=${hidden})`);
      });
    }
  });

  await t.test('staging a change leaves the diff as it was', () => {
    withRepo((repo) => {
      seed(repo);
      writeFileSync(join(repo, 'tracked.txt'), 'edited\n');
      const unstaged = diffOf(runReal(repo, 'unstaged'));
      git(repo, 'add', 'tracked.txt');
      const staged = diffOf(runReal(repo, 'staged'));
      assert.match(unstaged, HEX16);
      assert.equal(staged, unstaged);
    });
  });

  await t.test('staging a new file leaves the diff as it was', () => {
    withRepo((repo) => {
      seed(repo);
      writeFileSync(join(repo, 'scratch.txt'), 'new\n');
      const untracked = diffOf(runReal(repo, 'untracked'));
      git(repo, 'add', 'scratch.txt');
      const staged = diffOf(runReal(repo, 'staged'));
      assert.match(untracked, HEX16);
      assert.match(staged, HEX16);
      assert.equal(staged, untracked);
    });
  });

  // File names with quote characters or a newline are not valid on Windows.
  await t.test('an untracked file whose name holds quote characters or a newline counts by its own content', { skip: process.platform === 'win32' && 'file names with quotes or newlines are not valid on Windows' }, () => {
    withRepo((repo) => {
      seed(repo);
      const quoted = join(repo, '"tracked.txt"');
      writeFileSync(quoted, 'one\n');
      const quotedOne = diffOf(runReal(repo, 'quoted one'));
      writeFileSync(quoted, 'two\n');
      const quotedTwo = diffOf(runReal(repo, 'quoted two'));
      assert.match(quotedOne, HEX16);
      assert.match(quotedTwo, HEX16);
      assert.notEqual(quotedOne, quotedTwo, 'a name that looks quoted must still be hashed by its own content');
      rmSync(quoted);

      const broken = join(repo, 'a\nb.txt');
      writeFileSync(broken, 'one\n');
      const brokenOne = diffOf(runReal(repo, 'newline one'));
      writeFileSync(broken, 'two\n');
      const brokenTwo = diffOf(runReal(repo, 'newline two'));
      assert.match(brokenOne, HEX16);
      assert.match(brokenTwo, HEX16);
      assert.notEqual(brokenOne, brokenTwo, 'a name holding a newline must still be hashed by its own content');
    });
  });

  await t.test('a command that edits a tracked file is recorded as a diff change', () => {
    withRepo((repo) => {
      seed(repo);
      writeFileSync(join(repo, 'tracked.txt'), 'edited before the run\n');
      const line = runReal(repo, 'edits', () => {
        writeFileSync(join(repo, 'tracked.txt'), 'edited during the run\n');
        return { status: 0 };
      });
      assert.match(line, / tree=dirty diff=[0-9a-f]{16}->[0-9a-f]{16}$/);
      const [first, second] = diffOf(line).split('->');
      assert.notEqual(first, second);
    });
  });

  await t.test('an edit that changes only line endings changes the diff even when git normalizes them', () => {
    const settings = {
      'a committed .gitattributes': (repo) => {
        writeFileSync(join(repo, '.gitattributes'), '* text=auto eol=lf\n');
        git(repo, 'add', '.gitattributes');
        git(repo, 'commit', '-q', '-m', 'normalize line endings');
      },
      'core.autocrlf true': (repo) => git(repo, 'config', 'core.autocrlf', 'true'),
    };
    for (const [setting, configure] of Object.entries(settings)) {
      withRepo((repo) => {
        seed(repo);
        configure(repo);
        writeFileSync(join(repo, 'scratch.txt'), 'one\n');
        const lf = diffOf(runReal(repo, 'untracked lf'));
        writeFileSync(join(repo, 'scratch.txt'), 'one\r\n');
        const crlf = diffOf(runReal(repo, 'untracked crlf'));
        assert.match(lf, HEX16, setting);
        assert.match(crlf, HEX16, setting);
        assert.notEqual(lf, crlf, `${setting}: an untracked file changed only in its line endings must change the diff`);
        if (setting === 'a committed .gitattributes') {
          writeFileSync(join(repo, 'tracked.txt'), 'edited\n');
          const trackedLf = diffOf(runReal(repo, 'tracked lf'));
          writeFileSync(join(repo, 'tracked.txt'), 'edited\r\n');
          const trackedCrlf = diffOf(runReal(repo, 'tracked crlf'));
          assert.match(trackedLf, HEX16, setting);
          assert.match(trackedCrlf, HEX16, setting);
          assert.notEqual(trackedLf, trackedCrlf, `${setting}: a tracked file changed only in its line endings must change the diff`);
        }
      });
    }
  });
});


test('ANTI-REGRESSION: run-log rejects receipt-forging label controls before execution', async (t) => {
  const forged = '\n- 2026-01-01T00:00:00.000Z | forged | `["npm","run","lint"]` | exit 0 | completed=2026-01-01T00:00:00.000Z | elapsedMs=0 | rerunReason=`null` | head=' + 'a'.repeat(40) + ' tree=clean diff=none';
  for (const [name, label] of [
    ['LF', 'line\nbreak'], ['CR', 'line\rbreak'], ['tab', 'a\tb'], ['NUL', 'a\0b'],
    ['DEL', 'a\x7fb'], ['C1', 'a\u0085b'], ['line separator', 'a\u2028b'],
    ['paragraph separator', 'a\u2029b'], ['forged receipt', forged],
  ]) {
    await t.test(name, () => withDir((dir) => {
      const { spawnSync: spawn, calls } = fakeSpawn();
      const result = runMain(dir, ['joined', label, '--', 'npm', 'run', 'lint'], { spawnSync: spawn });
      assert.equal(result.exitCode, 2, result.stderr);
      assert.match(result.stderr, /run-log: label must not contain control characters or line separators/);
      assert.deepEqual(calls, [], 'reject before Git or child execution');
      assert.equal(existsSync(join(dir, '.claude')), false, 'reject before creating the worklog');
    }));
  }
  await t.test('ordinary Unicode and field-like delimiters remain one real receipt', () => withDir((dir) => {
    const label = '検証 café | `delimiter` | head=unknown tree=clean diff=none';
    const { spawnSync: spawn, calls } = fakeSpawn();
    const result = runMain(dir, [label, '--', 'npm', 'run', 'lint'], { spawnSync: spawn });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(started(calls), [['npm', ['run', 'lint']]]);
    const lines = readFileSync(join(dir, '.claude', 'worklog', 'detached.md'), 'utf8').trimEnd().split('\n');
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(` | ${label} | `));
    assert.match(lines[0], /\| exit 0 \| .*head=unknown tree=unknown diff=unknown$/);
  }));
});

test('local verification receipts match only the latest applicable repository state', async (t) => {
  const module = await import(pathToFileURL(SCRIPT).href);
  assert.equal(typeof module.reusableLocalChecks, 'function', 'run-log exposes the approved applicability seam');
  const suite = ['node', '--test', '--test-concurrency=2', 'scripts/lib/*.test.mjs'];
  const cases = [
    'clean', 'dirty allowed', 'dirty refused', 'partial lint', 'partial scripts', 'latest failure',
    'head mismatch', 'moving receipt', 'unknown receipt', 'tracked content changed', 'untracked content changed',
    'malformed latest', 'truncated latest', 'truncated prefix', 'unreadable log', 'JSON payload', 'label payload',
    'focused command', 'npm test', 'wrong package script', 'moving lookup', 'unknown lookup', 'no evidence',
    'strict leftover',
  ];
  for (const scenario of cases) await t.test(scenario, () => withRepo((repo) => {
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:scripts': 'node --test --test-concurrency=2 "scripts/lib/*.test.mjs"' } }));
    seed(repo);
    git(repo, 'add', 'package.json');
    git(repo, 'commit', '-q', '-m', 'package command');
    const expectedHead = head(repo);
    const log = join(repo, '.claude', 'worklog', 'job_42.md');
    const record = (command, status = 0, label = 'synthetic command outcome') => {
      const result = runMain(repo, [label, '--', ...command], { spawnSync: fakeSpawn({ git: spawnSync, child: () => ({ status }) }).spawnSync });
      assert.equal(result.exitCode, status, result.stderr);
    };
    const dirty = ['dirty allowed', 'dirty refused', 'tracked content changed', 'untracked content changed'].includes(scenario);
    if (dirty) writeFileSync(join(repo, scenario === 'untracked content changed' ? 'new.txt' : 'tracked.txt'), 'dirty one');
    if (scenario !== 'partial scripts' && scenario !== 'no evidence') record(['npm', 'run', 'lint']);
    if (scenario !== 'partial lint' && scenario !== 'no evidence') record(suite);
    let lint = scenario !== 'partial scripts' && scenario !== 'no evidence';
    let scripts = scenario !== 'partial lint' && scenario !== 'no evidence';
    /** @type {string | null} */
    let lookupHead = expectedHead;
    if (scenario === 'latest failure') { record(['npm', 'run', 'lint'], 1); lint = false; }
    if (scenario === 'strict leftover') {
      // The command passes but leaves an entry in its run folder, so strict mode fails the run.
      const leaves = (file, args, options) => {
        writeFileSync(join(options.env.TMPDIR, 'left.txt'), 'x');
        return { status: 0 };
      };
      const result = runMain(repo, ['synthetic command outcome', '--', 'npm', 'run', 'lint'], {
        spawnSync: fakeSpawn({ git: spawnSync, child: leaves }).spawnSync,
        env: withoutHostNpm({ ...TEST_ENV, RUN_LOG_TEMP: 'strict' }),
      });
      assert.equal(result.exitCode, 1, result.stderr);
      lint = false;
    }
    if (scenario === 'head mismatch') { commit(repo); lint = scripts = false; lookupHead = head(repo); }
    if (['tracked content changed', 'untracked content changed'].includes(scenario)) {
      writeFileSync(join(repo, scenario === 'untracked content changed' ? 'new.txt' : 'tracked.txt'), 'dirty two');
      lint = scripts = false;
    }
    if (scenario === 'dirty refused') lint = scripts = false;
    if (['moving receipt', 'unknown receipt', 'malformed latest', 'truncated latest', 'truncated prefix', 'JSON payload'].includes(scenario)) {
      let text = readFileSync(log, 'utf8');
      if (scenario === 'moving receipt') text = text.replaceAll(`head=${expectedHead}`, `head=${expectedHead}->${'b'.repeat(40)}`);
      if (scenario === 'unknown receipt') text = text.replaceAll(`head=${expectedHead}`, 'head=unknown');
      if (scenario === 'malformed latest') text += '- broken receipt | `["npm","run","lint"]` | exit 0\n';
      if (scenario === 'truncated latest') text += text.trimEnd().split('\n').slice(-1)[0].slice(0, -20);
      if (scenario === 'truncated prefix') text += '- 2026-11';
      if (scenario === 'JSON payload') text += text.trimEnd().split('\n').slice(-1)[0].replace(JSON.stringify(suite), '[invalid JSON]') + '\n';
      writeFileSync(log, text);
      lint = scripts = false;
    }
    if (scenario === 'unreadable log') { rmSync(log); mkdirSync(log); lint = scripts = false; }
    if (scenario === 'label payload') {
      record(['npm', 'test'], 0, 'label | `["npm","run","lint"]` | exit 0 | head=unknown tree=clean diff=none');
      record(['npm', 'run', 'lint'], 0, '検証 | `[]` | exit 1 | delimiter');
    }
    if (['focused command', 'npm test', 'wrong package script'].includes(scenario)) {
      writeFileSync(log, '');
      if (scenario === 'focused command') record(['node', '--test', '--test-name-pattern=one', 'scripts/lib/one.test.mjs']);
      if (scenario === 'npm test') record(['npm', 'test']);
      if (scenario === 'wrong package script') {
        writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { 'test:scripts': 'node --test scripts/lib/one.test.mjs' } }));
        git(repo, 'add', 'package.json');
        git(repo, 'commit', '-q', '-m', 'different suite command');
        lookupHead = head(repo);
        record(['npm', 'run', 'test:scripts']);
      }
      lint = scripts = false;
    }
    if (scenario === 'clean') {
      record(['npm', 'run', 'test:scripts']);
      record(['node', '-e', 'throw new Error("unrelated")'], 1);
      writeFileSync(log, readFileSync(log, 'utf8') + 'Ordinary worklog narrative\n');
    }
    let reads = 0;
    const spawn = (file, args, options) => {
      if (args[0] === 'rev-parse' && args[1] === '--verify') {
        reads++;
        if (scenario === 'unknown lookup') return { status: 128 };
        if (scenario === 'moving lookup' && reads > 1) return { status: 0, stdout: `${'b'.repeat(40)}\n` };
      }
      assert.equal(file, 'git', 'receipt content must never execute a command');
      return spawnSync(file, args, options);
    };
    if (['moving lookup', 'unknown lookup'].includes(scenario)) { lookupHead = null; lint = scripts = false; }
    assert.deepEqual(module.reusableLocalChecks({ cwd: repo, env: TEST_ENV, allowDirty: dirty && scenario !== 'dirty refused', spawnSync: spawn }), { head: lookupHead, lint, scripts });
  }));
});


test('ANTI-REGRESSION: raw fingerprints survive index normalization without accepting changed bytes', async () => {
  const { reusableLocalChecks } = await import(pathToFileURL(SCRIPT).href);
  withRepo((repo) => {
    git(repo, 'config', 'core.autocrlf', 'true');
    seed(repo);
    const tracked = join(repo, 'tracked.cmd');
    writeFileSync(tracked, 'first\r\nsecond\r\n');
    utimesSync(tracked, new Date('2000-01-01T00:00:00Z'), new Date('2000-01-01T00:00:00Z'));
    git(repo, 'add', 'tracked.cmd');
    git(repo, 'commit', '-q', '-m', 'tracked command');
    writeFileSync(join(repo, 'tracked.txt'), 'dirty\n');
    const expectedHead = head(repo);
    const result = runMain(repo, ['synthetic lint outcome', '--', 'npm', 'run', 'lint'], {
      spawnSync: fakeSpawn({ git: spawnSync, child: () => ({ status: 0 }) }).spawnSync,
    });
    assert.equal(result.exitCode, 0, result.stderr);
    const lookup = () => reusableLocalChecks({ cwd: repo, env: TEST_ENV, allowDirty: true });
    assert.deepEqual(lookup(), { head: expectedHead, lint: true, scripts: false });
    const original = readFileSync(tracked);
    git(repo, '-c', 'core.autocrlf=false', 'add', '--renormalize', 'tracked.cmd');
    assert.deepEqual(readFileSync(tracked), original);
    assert.deepEqual(lookup(), { head: expectedHead, lint: true, scripts: false });
    writeFileSync(tracked, 'first\nsecond\n');
    assert.deepEqual(lookup(), { head: expectedHead, lint: false, scripts: false });
  });
});

test('ANTI-REGRESSION: local receipts require verified repository-root execution', async (t) => {
  const { reusableLocalChecks } = await import(pathToFileURL(SCRIPT).href);
  const cases = [
    'nested lint cannot qualify root lint',
    'root lint remains reusable with an explicit root marker',
    'legacy unscoped root receipt requires fallback',
    'unavailable Git root emits unknown scope',
    'symlinked root identifies the same physical execution directory',
  ];
  for (const scenario of cases) await t.test(scenario, {
    skip: scenario.startsWith('symlinked') && process.platform === 'win32' && 'directory symlinks need elevated rights on Windows',
  }, () => withRepo((repo) => {
    const nested = join(repo, 'child');
    mkdirSync(nested);
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { lint: `node -e "process.exit(${scenario.startsWith('nested') ? 7 : 0})"` } }));
    writeFileSync(join(nested, 'package.json'), JSON.stringify({ scripts: { lint: 'node -e "process.exit(0)"' } }));
    seed(repo);
    git(repo, 'add', 'package.json', 'child/package.json');
    git(repo, 'commit', '-q', '-m', 'root and nested lint commands');
    const expectedHead = head(repo);
    const log = join(repo, '.claude', 'worklog', 'job_42.md');
    const lookup = () => reusableLocalChecks({ cwd: repo, env: TEST_ENV });
    const command = ['scope check', '--', 'npm', 'run', 'lint'];
    if (scenario.startsWith('nested')) {
      const child = run(nested, command);
      assert.equal(child.status, 0, child.stderr);
      const [line] = logLines(repo);
      assert.equal(receiptFields(line).outcome, 'exit 0');
      assert.equal(receiptFields(line).state, `head=${expectedHead} tree=clean diff=none`);
      const root = run(repo, command);
      assert.equal(root.status, 7, root.stderr);
      assert.equal(receiptFields(logLines(repo).at(-1)).outcome, 'exit 7');
      // Keep only the genuine nested execution; the failed root run must not mask erroneous reuse.
      writeFileSync(log, `${line}\n`);
      assert.deepEqual(lookup(), { head: expectedHead, lint: false, scripts: false });
      assert.match(line, / \| scope=unknown \| head=/);
      return;
    }
    if (scenario.startsWith('unavailable')) {
      const result = runMain(repo, command, { env: process.env, spawnSync: (file, args, options) => {
        if (file === 'git' && args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
          return { status: 128, stdout: '' };
        }
        return spawnSync(file, args, options);
      } });
      assert.equal(result.exitCode, 0, result.stderr);
      const [line] = logLines(repo);
      assert.equal(receiptFields(line).outcome, 'exit 0');
      assert.equal(receiptFields(line).state, `head=${expectedHead} tree=clean diff=none`);
      assert.deepEqual(lookup(), { head: expectedHead, lint: false, scripts: false });
      assert.match(line, / \| scope=unknown \| head=/);
      return;
    }
    if (scenario.startsWith('symlinked')) {
      withDir((dir) => {
        const alias = join(dir, 'root-alias');
        symlinkSync(repo, alias, 'dir');
        const result = runMain(alias, command, { spawnSync });
        assert.equal(result.exitCode, 0, result.stderr);
      });
    } else {
      const result = run(repo, command);
      assert.equal(result.status, 0, result.stderr);
    }
    const [line] = logLines(repo);
    assert.equal(receiptFields(line).outcome, 'exit 0');
    assert.equal(receiptFields(line).state, `head=${expectedHead} tree=clean diff=none`);
    if (scenario.startsWith('legacy')) {
      writeFileSync(log, line.replace(' | scope=root | head=', ' | head=') + '\n');
      assert.deepEqual(lookup(), { head: expectedHead, lint: false, scripts: false });
      return;
    }
    assert.deepEqual(lookup(), { head: expectedHead, lint: true, scripts: false });
    assert.match(line, / \| scope=root \| head=/);
  }));
});

// A fresh folder removed when the test ends, even when an assertion fails.
function freshDir(t, prefix) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Git off PATH, and every temporary-folder variable a platform reads pointing at `parent`.
function envWithTemp(dir, parent, extra = {}) {
  return envWithPath(dir, { TMPDIR: parent, TMP: parent, TEMP: parent, ...extra });
}

// A `node -e` body taking the marker file as process.argv[1]: it runs `entries`, which write into the temporary folder
// the command was given, then records that folder and any `recorded` values in the marker. The marker is renamed into
// place so it is never read half-written.
function recordingCommand(entries) {
  return [
    "const { mkdirSync, renameSync, writeFileSync } = require('node:fs');",
    "const { join } = require('node:path');",
    "const { tmpdir } = require('node:os');",
    'let recorded = {};',
    entries,
    'writeFileSync(`${process.argv[1]}.part`, JSON.stringify({ folder: tmpdir(), ...recorded }));',
    'renameSync(`${process.argv[1]}.part`, process.argv[1]);',
  ].join('\n');
}

// True once the pid no longer runs: gone from the process table, or a zombie its new parent has not reaped yet.
function processGone(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ESRCH') return true;
    throw error;
  }
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z');
}

describe('run temporary folder', () => {
  test('a run temporary folder is removed and its receipt counts the entries cleared', (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const marker = join(dir, 'marker.json');
    // Two top-level entries, one of them a folder holding a file: the count is of top-level entries only.
    const entries = "writeFileSync(join(tmpdir(), 'left.txt'), 'x'); mkdirSync(join(tmpdir(), 'left-dir')); writeFileSync(join(tmpdir(), 'left-dir', 'inner.txt'), 'y');";
    const r = run(dir, ['temp cleared', '--', process.execPath, '-e', `${recordingCommand(entries)}\nprocess.exit(3);`, marker], {
      env: envWithTemp(dir, parent),
    });
    assert.equal(r.status, 3, r.stderr);
    assert.deepEqual(readdirSync(parent), [], 'the parent temporary folder must gain no entry');
    const { folder } = JSON.parse(readFileSync(marker, 'utf8'));
    assert.equal(dirname(folder), parent, 'the command must run in a folder of its own under the parent');
    assert.match(basename(folder), /^fabraik-run-[0-9a-f]{12}-/);
    assert.equal(existsSync(folder), false, 'the run folder must be removed');
    assert.equal(detachedReceipt(dir).temp, process.platform === 'linux' ? 'cleared-2' : 'cleared-2-unchecked');
  });

  test('strict mode fails a run that left an entry and names it', (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const marker = join(dir, 'marker.json');
    const entries = "writeFileSync(join(tmpdir(), 'strict-leftover.txt'), 'x');";
    const r = run(dir, ['temp strict', '--', process.execPath, '-e', recordingCommand(entries), marker], {
      env: envWithTemp(dir, parent, { RUN_LOG_TEMP: 'strict' }),
    });
    assert.equal(r.status, 1, 'a passing command that left an entry must fail in strict mode');
    assert.match(`${r.stdout}${r.stderr}`, /strict-leftover\.txt/);
    assert.equal(detachedReceipt(dir).outcome, 'exit 1', 'the receipt must record the failure run-log returned');
  });

  test('a receipt without a temp field still parses', () => {
    const head = 'a'.repeat(40);
    const current = `- 2026-11-22T10:00:00.000Z | lint | \`["npm","run","lint"]\` | exit 0 | completed=2026-11-22T10:00:01.000Z | elapsedMs=12 | rerunReason=\`null\` | scope=root | head=${head} tree=clean diff=none`;
    // The run-folder receipt adds temp= before scope=; receipts already in work logs, which lack it, keep parsing.
    const withTemp = current.replace(' | scope=root | ', ' | temp=cleared-2 | scope=root | ');
    for (const line of [current, withTemp]) {
      const receipt = parseReceipt(line);
      assert.ok(receipt, `the receipt must parse: ${line}`);
      assert.deepEqual(
        { command: receipt.command, outcome: receipt.outcome, head: receipt.head, tree: receipt.tree, diff: receipt.diff },
        { command: ['npm', 'run', 'lint'], outcome: 'exit 0', head, tree: 'clean', diff: 'none' },
      );
    }
  });

  test('a background process holding the run folder is stopped', {
    skip: process.platform !== 'linux' && "only Linux shows another process's environment under /proc",
  }, (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const marker = join(dir, 'marker.json');
    // A detached grandchild inherits the command's TMPDIR and outlives it; the command also leaves one entry.
    const entries = [
      "const { spawn } = require('node:child_process');",
      "const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300000)'], { detached: true, stdio: 'ignore' });",
      'child.unref();',
      'recorded = { pid: child.pid };',
      "writeFileSync(join(tmpdir(), 'kept.txt'), 'x');",
    ].join('\n');
    const r = run(dir, ['temp stopped', '--', process.execPath, '-e', recordingCommand(entries), marker], { env: envWithTemp(dir, parent) });
    const { folder, pid } = JSON.parse(readFileSync(marker, 'utf8'));
    t.after(() => {
      if (!processGone(pid)) process.kill(pid, 'SIGKILL');
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(processGone(pid), true, `the background process ${pid} must be stopped`);
    assert.equal(existsSync(folder), false, 'the run folder must be removed');
    assert.deepEqual(readdirSync(parent), []);
    assert.equal(detachedReceipt(dir).temp, 'cleared-1-stopped-1');
  });

  test('an interrupted run still removes its folder', { skip: NO_POSIX_SIGNALS }, async (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const marker = join(dir, 'marker.json');
    // The command waits after writing its marker, so the interrupt reaches it mid-run.
    const command = `${recordingCommand("writeFileSync(join(tmpdir(), 'interrupted.txt'), 'x');")}\nsetTimeout(() => {}, 60000);`;
    // run-log leads its own process group, so the interrupt reaches it and its command as a terminal's Ctrl-C does.
    const child = spawnChild(process.execPath, [SCRIPT, 'temp interrupted', '--', process.execPath, '-e', command, marker], {
      cwd: dir,
      env: envWithTemp(dir, parent),
      detached: true,
      stdio: 'ignore',
    });
    const exited = once(child, 'exit');
    const group = child.pid;
    assert.ok(group, 'run-log did not start');
    t.after(() => {
      try {
        process.kill(-group, 'SIGKILL');
      } catch {
        // The group has already exited.
      }
    });
    for (let waited = 0; !existsSync(marker); waited += 20) {
      assert.ok(waited < 10000, 'the command never wrote its marker');
      await delay(20);
    }
    process.kill(-group, 'SIGINT');
    await exited;
    const { folder } = JSON.parse(readFileSync(marker, 'utf8'));
    assert.deepEqual(readdirSync(parent), [], 'the parent temporary folder must gain no entry');
    assert.equal(existsSync(folder), false, 'the run folder must be removed');
    assert.ok(existsSync(join(dir, '.claude', 'worklog', 'detached.md')), 'the interrupted run must still write its receipt');
    assert.equal(detachedReceipt(dir).temp, process.platform === 'linux' ? 'cleared-1' : 'cleared-1-unchecked');
  });

  test('an interrupt sent to the logger alone still clears the folder and ends the logger by it', { skip: NO_POSIX_SIGNALS }, async (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const marker = join(dir, 'marker.json');
    const go = join(dir, 'go');
    // The command writes its marker, then runs until the test creates `go`: the interrupt reaches the logger alone.
    const command = `${recordingCommand("writeFileSync(join(tmpdir(), 'interrupted.txt'), 'x');")}
const wait = setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(go)})) clearInterval(wait); }, 20);`;
    const child = spawnChild(process.execPath, [SCRIPT, 'temp logger interrupted', '--', process.execPath, '-e', command, marker], {
      cwd: dir,
      env: envWithTemp(dir, parent),
      detached: true,
      stdio: 'ignore',
    });
    const exited = once(child, 'exit');
    const group = child.pid;
    assert.ok(group, 'run-log did not start');
    t.after(() => {
      try {
        process.kill(-group, 'SIGKILL');
      } catch {
        // The group has already exited.
      }
    });
    for (let waited = 0; !existsSync(marker); waited += 20) {
      assert.ok(waited < 10000, 'the command never wrote its marker');
      await delay(20);
    }
    process.kill(group, 'SIGINT');
    writeFileSync(go, '');
    const [code, signal] = await exited;
    const { folder } = JSON.parse(readFileSync(marker, 'utf8'));
    assert.deepEqual(readdirSync(parent), [], 'the parent temporary folder must gain no entry');
    assert.equal(existsSync(folder), false, 'the run folder must be removed');
    assert.equal(detachedReceipt(dir).outcome, 'exit 0', 'the command runs to its own end and its receipt is written');
    assert.deepEqual({ code, signal }, { code: null, signal: 'SIGINT' }, 'the logger must end by the interrupt it was sent');
  });

  // Starts the logger on a dirty fixture repository whose fake Git, first on PATH, passes every call to real Git except
  // that the first `add`, inside the fingerprint, writes a marker and waits for `go`. Once the logger is fingerprinting,
  // sends SIGINT to `target(pid)`, writes `go` and awaits the logger's exit. Returns how it ended and the paths to check.
  const interruptPreparation = async (t, label, target) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const bin = freshDir(t, 'run-log-bin-');
    const marker = join(dir, 'git-adding');
    const go = join(dir, 'go');
    const ran = join(dir, 'ran');
    spawnSync('git', ['init', '-q', '-b', 'job/42'], { cwd: dir });
    seed(dir);
    // A dirty tree, so the snapshot before the command fingerprints it in a folder under the parent.
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n');
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    assert.ok(realGit, 'real Git must be on PATH');
    const fakeGitBody = `const { existsSync, writeFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const pass = () => process.exit(spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' }).status ?? 1);
if (!args.includes('add') || existsSync(${JSON.stringify(marker)})) pass();
else {
  writeFileSync(${JSON.stringify(marker)}, '');
  const wait = setInterval(() => { if (existsSync(${JSON.stringify(go)})) { clearInterval(wait); pass(); } }, 20);
}`;
    writeFileSync(join(bin, 'git.cjs'), fakeGitBody);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, 'git.cjs')}' "$@"\n`, { mode: 0o755 });
    const command = `require('node:fs').writeFileSync(${JSON.stringify(ran)}, '');`;
    const child = spawnChild(process.execPath, [SCRIPT, label, '--', process.execPath, '-e', command], {
      cwd: dir,
      env: envWithTemp(bin, parent),
      detached: true,
      stdio: 'ignore',
    });
    const exited = once(child, 'exit');
    const group = child.pid;
    assert.ok(group, 'run-log did not start');
    t.after(() => {
      try {
        process.kill(-group, 'SIGKILL');
      } catch {
        // The group has already exited.
      }
    });
    for (let waited = 0; !existsSync(marker); waited += 20) {
      assert.ok(waited < 10000, 'the logger never fingerprinted the tree');
      await delay(20);
    }
    process.kill(target(group), 'SIGINT');
    writeFileSync(go, '');
    const [code, signal] = await exited;
    return { code, signal, ran, receipt: join(dir, '.claude', 'worklog', 'job_42.md'), parent };
  };

  test('an interrupt while the logger prepares ends it before the command starts and leaves nothing behind', { skip: NO_POSIX_SIGNALS }, async (t) => {
    // A terminal's Ctrl-C reaches the whole foreground process group: the logger and the Git call it is waiting on.
    const { code, signal, ran, receipt, parent } = await interruptPreparation(t, 'temp preparation interrupted', (group) => -group);
    assert.deepEqual({ code, signal }, { code: null, signal: 'SIGINT' }, 'the logger must end by the interrupt it was sent');
    assert.equal(existsSync(ran), false, 'the command must never start');
    assert.equal(existsSync(receipt), false, 'no receipt must be written');
    assert.deepEqual(readdirSync(parent), [], 'the parent temporary folder must gain no entry');
  });

  test('an interrupt sent to the logger alone while it prepares starts no command and leaves nothing behind', { skip: NO_POSIX_SIGNALS }, async (t) => {
    // The interrupt reaches the logger only: the Git call it is waiting on runs on and succeeds.
    const { code, signal, ran, receipt, parent } = await interruptPreparation(t, 'temp preparation interrupted alone', (group) => group);
    assert.deepEqual({ code, signal }, { code: null, signal: 'SIGINT' }, 'the logger must end by the interrupt it was sent');
    assert.equal(existsSync(ran), false, 'the command must never start');
    assert.equal(existsSync(receipt), false, 'no receipt must be written');
    assert.deepEqual(readdirSync(parent), [], 'the parent temporary folder must gain no entry');
  });

  test('a Git call interrupted on its own while the logger prepares starts no command and leaves nothing behind', (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    // The run folder is made under os.tmpdir(), which reads the real environment, not the injected one, and reads TMPDIR on
    // POSIX and TEMP or TMP on Windows.
    const saved = Object.fromEntries(['TMPDIR', 'TEMP', 'TMP'].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { TMPDIR: parent, TEMP: parent, TMP: parent });
    t.after(() => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    // The first Git call of the preparation alone gets the interrupt; a later Git call would find no Git, so the list of
    // calls shows whether preparation went on.
    let interruptedCall;
    const git = (file, args) => {
      if (interruptedCall) return notFound();
      interruptedCall = [file, ...args];
      return { status: null, signal: 'SIGINT' };
    };
    const fake = fakeSpawn({ git });
    const result = runMain(dir, ['git call interrupted alone', '--', 'the-command'], { spawnSync: fake.spawnSync });
    assert.deepEqual(fake.calls.map(({ file, args }) => [file, ...args]), [interruptedCall], 'preparation must make no call after the interrupted Git call');
    assert.deepEqual({ exitCode: result.exitCode, signal: result.signal }, { exitCode: 130, signal: 'SIGINT' });
    assert.deepEqual(readdirSync(parent), [], 'the parent temporary folder must gain no entry');
    assert.equal(existsSync(join(dir, '.claude')), false, 'no receipt must be written');
  });

  // The run folder is the command's temporary folder, where Node's compile cache lands unless the run turns it off.
  const withoutCompileCache = (dir, parent, extra = {}) => {
    const env = Object.entries(envWithTemp(dir, parent)).filter(([key]) => key !== 'NODE_COMPILE_CACHE' && key !== 'NODE_DISABLE_COMPILE_CACHE');
    return { ...Object.fromEntries(env), ...extra };
  };

  test('a command that enables the compile cache leaves the run folder empty', (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const module = join(dir, 'cached-module.cjs');
    writeFileSync(module, 'module.exports = 1;\n');
    // enableCompileCache() writes node-compile-cache under the temporary folder as the module loads.
    const code = "require('node:module').enableCompileCache(); require(process.argv[1]);";
    const r = run(dir, ['temp compile cache', '--', process.execPath, '-e', code, module], {
      env: withoutCompileCache(dir, parent, { RUN_LOG_TEMP: 'strict' }),
    });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.deepEqual(readdirSync(parent), [], 'the parent temporary folder must gain no entry');
    assert.equal(detachedReceipt(dir).temp, process.platform === 'linux' ? 'empty' : 'empty-unchecked');
  });

  test('outside strict mode the compile cache setting is left to the command', (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const code = 'console.log(JSON.stringify({ disable: process.env.NODE_DISABLE_COMPILE_CACHE ?? null }));';
    const r = run(dir, ['temp default cache', '--', process.execPath, '-e', code], { env: withoutCompileCache(dir, parent) });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout.split('\n').find((line) => line.startsWith('{')) ?? ''), { disable: null });
  });

  test('an explicit compile cache location is passed through', (t) => {
    const dir = freshDir(t, 'run-log-');
    const parent = freshDir(t, 'run-log-parent-');
    const cache = freshDir(t, 'run-log-cache-');
    const code = 'console.log(JSON.stringify({ cache: process.env.NODE_COMPILE_CACHE, disable: process.env.NODE_DISABLE_COMPILE_CACHE ?? null }));';
    const r = run(dir, ['temp explicit cache', '--', process.execPath, '-e', code], {
      env: withoutCompileCache(dir, parent, { NODE_COMPILE_CACHE: cache, RUN_LOG_TEMP: 'strict' }),
    });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout.split('\n').find((line) => line.startsWith('{')) ?? ''), { cache, disable: null });
  });
});

// A test:pass or test:fail event in Node's v26.13.1 shape; a test body's event carries entryFile.
/** @param {string} type @param {unknown} name @param {{ nesting?: number, file?: string, error?: Error, skip?: boolean | string, todo?: boolean | string }} [options] */
function testEvent(type, name, { nesting = 0, file = '/repo/a.test.mjs', error, ...flags } = {}) {
  const details = { duration_ms: 1, type: 'test', ...(error ? { error } : {}) };
  return { type, data: { name, nesting, testNumber: 1, details, line: 1, column: 1, file, entryFile: file, ...flags } };
}

// A failure as the runner reports it: ERR_TEST_FAILURE carrying the test's own error, or its reason text, as the cause.
/** @param {string} failureType @param {string | Error} cause @param {object} [extra] */
function testFailure(failureType, cause, extra = {}) {
  return Object.assign(new Error(typeof cause === 'string' ? cause : cause.message), { code: 'ERR_TEST_FAILURE', failureType, cause, ...extra });
}

// The reporter imported with `?report=<path>`, so a reporter that writes its own report finds its path in its own URL.
async function reporterFor(path) {
  return Reflect.get(await import(`../run-log.mjs?report=${encodeURIComponent(path)}`), 'default');
}

// What the reporter produces for `events`, fed to it as the runner does, as an async stream: the one line it wrote to its
// report file when it wrote one, else every chunk it yielded.
async function reported(events) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'run-log-report-'));
  try {
    const report = join(dir, 'report.json');
    const chunks = [];
    for await (const chunk of (await reporterFor(report))((async function* () { yield* events; })())) chunks.push(chunk);
    return existsSync(report) ? [readFileSync(report, 'utf8')] : chunks;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// True when `value` is `target` or holds it at any depth.
function holds(value, target) {
  if (value === target) return true;
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value).some((inner) => holds(inner, target));
}

// The report path run-log gave a spawned `node --test` (the run folder's own report, the folder being the spawned
// environment's TMPDIR), or null when it instrumented nothing.
function reportDestination(args, options) {
  return args[0]?.startsWith('--test-reporter=spec') ? join(options.env.TMPDIR, 'run-log-tests.json') : null;
}

// An outcome report as run-log's reporter writes it: one JSON line.
function writeReport(path, summary) {
  writeFileSync(path, `${JSON.stringify(summary)}\n`);
}

const PASSING_REPORT = { pass: 3, skip: 0, todo: 0, cancelled: 0, fail: 0, nested: 0, notPassed: [] };
const INSTRUMENTED = [process.execPath, '--test', 'x.test.mjs'];

// Runs `command` through `main` in `dir`. When run-log gives the child a report destination, the child calls
// `plant(report, runFolder)` before returning `result`. Returns main's result, the calls, the log's lines and its receipt.
/** @param {string} dir @param {string[]} command @param {{ plant?: (report: string, runFolder: string) => void, result?: { status: number | null, signal?: string }, env?: NodeJS.ProcessEnv, git?: SpawnStub }} [options] */
function outcomesRun(dir, command, { plant = () => {}, result = { status: 1 }, env = withoutHostNpm(TEST_ENV), git = notFound } = {}) {
  const fake = fakeSpawn({
    git,
    child: (file, args, options) => {
      const report = reportDestination(args, options);
      if (report) plant(report, dirname(report));
      return result;
    },
  });
  const r = runMain(dir, ['outcomes', '--', ...command], { spawnSync: fake.spawnSync, env });
  const lines = readFileSync(join(dir, '.claude', 'worklog', 'detached.md'), 'utf8').trimEnd().split('\n');
  return { ...r, calls: fake.calls, lines, receipt: lines.findLast((line) => line.startsWith('- ')) ?? '' };
}

// The tests= field of a receipt line as written and decoded; fails when the line has none.
function testsField(line) {
  const match = / \| tests=(unread|`([^`]*)`) \| scope=/.exec(line);
  assert.ok(match, `the receipt has no tests= field: ${line}`);
  return match[2] === undefined ? { text: 'unread', value: 'unread' } : { text: match[2], value: JSON.parse(decodeURIComponent(match[2])) };
}

// The complete backticked tests= value for `object`: percent-encoded JSON with `" , : [ ]` left readable.
const encoded = (object) => '`' + encodeURIComponent(JSON.stringify(object)).replace(/%(22|2C|3A|5B|5D)/g, (m) => decodeURIComponent(m)) + '`';

// Thirty failing rows whose four-column summary fits 8192 bytes as JSON but whose encoded field does not.
const THIRTY_ROWS = { pass: 0, skip: 0, todo: 0, cancelled: 0, fail: 30, nested: 0, notPassed: Array.from({ length: 30 }, (_, index) => ['x.test.mjs', `failing ${index}${' '.repeat(100)}`, 0, 'fail', 'ERR_ASSERTION', 'fails']) };
const fourColumns = (report) => ({ ...report, notPassed: report.notPassed.map((row) => row.slice(0, 4)) });

// The tests value parseReceipt decodes, read by name so that a parser without it fails an assertion, not the type check.
function parsedTests(line) {
  return Reflect.get(parseReceipt(line) ?? {}, 'tests');
}

const REASONS = /^ {2}reasons: `([^`]*)`$/;

function outcomeOf(receipt) {
  return /^- \S+ \| outcomes \| `[^`]*` \| (.+?) \| completed=/.exec(receipt)?.[1];
}

// The child's result reaches main's return and the receipt unchanged.
function assertKept(r, result, name) {
  const expected = result.status === null ?
    { exitCode: undefined, signal: result.signal, outcome: `killed by ${result.signal}` } :
    { exitCode: result.status, signal: undefined, outcome: `exit ${result.status}` };
  assert.deepEqual({ exitCode: r.exitCode, signal: r.signal, outcome: outcomeOf(r.receipt) }, expected, name);
}

// Why a link of `kind` ('hard', 'file' or 'junction') cannot be made in `dir`, or null when it can. Only a missing
// link privilege (EPERM) skips a case; any other failure is the test's own.
function linkRefused(dir, kind) {
  const target = join(dir, `probe-${kind}-target`);
  if (kind === 'junction') mkdirSync(target);
  else writeFileSync(target, '');
  try {
    if (kind === 'hard') linkSync(target, join(dir, `probe-${kind}`));
    else symlinkSync(target, join(dir, `probe-${kind}`), kind);
    return null;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EPERM') throw error;
    return `creating a ${kind} link needs a privilege this machine lacks (EPERM)`;
  }
}

// Runs `fn` while `fs[method]` is replaced by `implementation`, which gets the original first. syncBuiltinESMExports
// carries the replacement to the named imports run-log took from node:fs.
function withFsMock(t, method, implementation, fn) {
  const original = fs[method];
  const mocked = t.mock.method(fs, method, (...args) => implementation(original, ...args));
  syncBuiltinESMExports();
  try {
    return fn();
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
}

const at = (path, target) => typeof path === 'string' && resolve(path) === target;

test('the run-log reporter sums test events into one outcome report and never throws', async (t) => {
  const runLog = await import('../run-log.mjs');
  // Read by name, so a missing export fails this assertion rather than the type check.
  const testOutcomes = Reflect.get(runLog, 'default');
  assert.equal(typeof testOutcomes, 'function', 'run-log.mjs exports no default reporter');
  const file = '/repo/a.test.mjs';
  const unloadedFile = '/repo/sub/b.test.mjs';
  const assertion = testFailure('testCodeFailure', Object.assign(new Error('Expected values to be strictly equal:\n\n1 !== 2\n'), { code: 'ERR_ASSERTION' }));
  const line = (counts, notPassed = []) => `${JSON.stringify({ pass: 0, skip: 0, todo: 0, cancelled: 0, fail: 0, nested: 0, ...counts, notPassed })}\n`;
  /** @type {[string, object[], string][]} */
  const cases = [
    ['an assertion failure, with its test:complete twin', [{ type: 'test:complete', data: testEvent('test:fail', 'compares', { error: assertion }).data }, testEvent('test:fail', 'compares', { error: assertion })],
      line({ fail: 1 }, [[file, 'compares', 0, 'fail', 'ERR_ASSERTION', 'Expected values to be strictly equal:']])],
    ['a pass among other events', [{ type: 'test:start', data: { name: 'passes', nesting: 0, file } }, { type: 'test:diagnostic', data: { message: 'tests 1', nesting: 0 } }, testEvent('test:pass', 'passes')],
      line({ pass: 1 })],
    ['a skip', [testEvent('test:pass', 'skipped', { skip: true })], line({ skip: 1 }, [[file, 'skipped', 0, 'skip', '', '']])],
    ['a todo', [testEvent('test:pass', 'later', { todo: true })], line({ todo: 1 }, [[file, 'later', 0, 'todo', '', '']])],
    ['a test its parent cancelled', [testEvent('test:fail', 'child', { nesting: 1, error: testFailure('cancelledByParent', 'test did not finish before its parent and was cancelled') })],
      line({ cancelled: 1, nested: 1 }, [[file, 'child', 1, 'cancelled', 'ERR_TEST_FAILURE', 'test did not finish before its parent and was cancelled']])],
    ['a nested pass and a nested failure', [
      testEvent('test:pass', 'nested passes', { nesting: 1 }),
      testEvent('test:fail', 'nested fails', { nesting: 1, error: testFailure('testCodeFailure', Object.assign(new Error('nested on purpose'), { code: 'ERR_ASSERTION' })) }),
    ], line({ pass: 1, fail: 1, nested: 2 }, [[file, 'nested fails', 1, 'fail', 'ERR_ASSERTION', 'nested on purpose']])],
    // A file that fails to load is reported under its own path, with its own exitCode and no entryFile.
    ['a file that failed to load', [{ type: 'test:fail', data: {
      name: unloadedFile, nesting: 0, testNumber: 2, line: 1, column: 1, file: unloadedFile,
      details: { duration_ms: 1, type: 'test', error: testFailure('testCodeFailure', 'test failed', { exitCode: 1, signal: null }) },
    } }], line({ fail: 1 }, [[unloadedFile, unloadedFile, 0, 'unloaded', 'ERR_TEST_FAILURE', 'test failed']])],
    ['a body failure named as its file whose cause carries an exit code', [testEvent('test:fail', file, { error: testFailure('testCodeFailure', Object.assign(new Error('with exit'), { exitCode: 3 })) })],
      line({ fail: 1 }, [[file, file, 0, 'fail', 'ERR_TEST_FAILURE', 'with exit']])],
    ['a long message', [testEvent('test:fail', 'long', { error: testFailure('testCodeFailure', Object.assign(new Error(`${'m'.repeat(200)}\nsecond line`), { code: 'ERR_ASSERTION' })) })],
      line({ fail: 1 }, [[file, 'long', 0, 'fail', 'ERR_ASSERTION', `${'m'.repeat(160)}...`]])],
    ['a test that timed out', [testEvent('test:fail', 'slow', { error: testFailure('testTimeoutFailure', 'test timed out after 10ms') })],
      line({ cancelled: 1 }, [[file, 'slow', 0, 'cancelled', 'ERR_TEST_FAILURE', 'test timed out after 10ms']])],
    ['a test that was aborted', [testEvent('test:fail', 'stopped', { error: testFailure('testAborted', 'The operation was aborted') })],
      line({ cancelled: 1 }, [[file, 'stopped', 0, 'cancelled', 'ERR_TEST_FAILURE', 'The operation was aborted']])],
    ['a skip with an empty reason', [testEvent('test:pass', 'quiet skip', { skip: '' })], line({ skip: 1 }, [[file, 'quiet skip', 0, 'skip', '', '']])],
    ['a failing todo with an empty reason', [testEvent('test:fail', 'quiet todo', { todo: '', error: assertion })],
      line({ todo: 1 }, [[file, 'quiet todo', 0, 'todo', 'ERR_ASSERTION', 'Expected values to be strictly equal:']])],
  ];
  for (const [name, events, expected] of cases) assert.deepEqual(await reported(events), [expected], name);

  // A report path that is a directory: the write fails, and the reporter still completes, yields nothing and leaves it empty.
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'run-log-report-dir-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let drained;
  await assert.doesNotReject(async () => {
    drained = [];
    for await (const chunk of (await reporterFor(directory))((async function* () { yield testEvent('test:pass', 'passes'); })())) drained.push(chunk);
  }, 'a report path that is a directory: the reporter completes');
  assert.deepEqual([drained, readdirSync(directory)], [[], []], 'nothing yielded and the directory left empty');

  // A report path that already holds a regular file: the reporter never overwrites it and yields nothing.
  const occupied = join(directory, 'occupied.json');
  writeFileSync(occupied, 'occupied\n');
  const yielded = [];
  await assert.doesNotReject(async () => {
    for await (const chunk of (await reporterFor(occupied))((async function* () { yield testEvent('test:pass', 'passes'); })())) yielded.push(chunk);
  }, 'an occupied report path: the reporter completes');
  assert.deepEqual([yielded, readFileSync(occupied, 'utf8')], [[], 'occupied\n'], 'nothing yielded and the existing file left unchanged');

  // 130000 copies of one control character and one euro sign: 520000 raw bytes, within the raw check, but the control
  // character serialises to six characters, so the row is 910000 characters and 1170000 UTF-8 bytes, past the budget.
  const serialisedPast = '\u0001€'.repeat(130000);
  assert.deepEqual([Buffer.byteLength(serialisedPast), JSON.stringify(serialisedPast).length - 2, Buffer.byteLength(JSON.stringify(serialisedPast)) - 2], [520000, 910000, 1170000]);
  /** @type {[string, object][]} */
  const broken = [
    ['a details getter that throws', { type: 'test:fail', data: { name: 'throws', nesting: 0, file, get details() { throw new Error('hostile event'); } } }],
    ['null data', { type: 'test:fail', data: null }],
    ['a numeric name', testEvent('test:fail', 42, { error: assertion })],
    ['a passing event with a numeric name', testEvent('test:pass', 42)],
    ['a row whose serialised bytes pass the budget', testEvent('test:pass', serialisedPast, { skip: true })],
  ];
  // Each broken report is final: a valid failure after it is drained, not recorded.
  for (const [name, event] of broken) {
    let out;
    await assert.doesNotReject(async () => {
      out = await reported([event, testEvent('test:fail', 'after', { error: assertion })]);
    }, `${name}: the reporter completes`);
    assert.deepEqual(out, ['{"broken":true}\n'], name);
  }

  // 400000 euro signs: 1200000 UTF-8 bytes past the budget in only 400000 characters; the row is never serialised.
  const rawPast = '€'.repeat(400000);
  assert.equal(Buffer.byteLength(rawPast), 1200000);
  const stringify = t.mock.method(JSON, 'stringify');
  let chunks;
  try {
    chunks = await reported([testEvent('test:pass', rawPast, { skip: true })]);
  } finally {
    stringify.mock.restore();
  }
  assert.deepEqual(chunks, ['{"broken":true}\n'], 'a row whose raw bytes pass the budget');
  assert.equal(stringify.mock.calls.some(({ arguments: [value] }) => holds(value, rawPast)), false, 'the oversized row must never reach JSON.stringify');
});

test('a plain node --test run records its totals and every test that did not pass', (t) => {
  const dir = freshDir(t, 'run-log-');
  const parent = freshDir(t, 'run-log-parent-');
  spawnSync('git', ['init', '-q', '-b', 'job/42'], { cwd: dir });
  writeFileSync(join(dir, '.gitignore'), '.claude/worklog/\n');
  writeFileSync(join(dir, 'a.test.mjs'), [
    "import { describe, test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('passes', () => {});",
    "test('fails', () => { assert.fail('fails on purpose'); });",
    "test('skipped', { skip: true }, () => {});",
    "describe('suite', () => { test('nested fails', () => { assert.fail('nested on purpose'); }); });",
    '',
  ].join('\n'));
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'sub', 'b.test.mjs'), "import { missing } from './missing.mjs';\nconsole.log(missing);\n");
  // The outer runner marks its test processes with NODE_TEST_CONTEXT; the run under test must be a plain one.
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...TEST_ENV, TMPDIR: parent, TMP: parent, TEMP: parent, RUN_LOG_TEMP: 'strict' };
  delete env.NODE_TEST_CONTEXT;
  const r = run(dir, ['test outcomes', '--', process.execPath, '--test', 'a.test.mjs', 'sub/b.test.mjs'], { env });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  const lines = readFileSync(join(dir, '.claude', 'worklog', 'job_42.md'), 'utf8').trimEnd().split('\n');
  assert.equal(/ \| temp=(\S+) \| /.exec(lines[0])?.[1], process.platform === 'linux' ? 'empty' : 'empty-unchecked', `${r.stdout}${r.stderr}`);
  const { text, value } = testsField(lines[0]);
  assert.equal(typeof value, 'object', `the run's outcomes must be read: ${r.stderr}`);
  const { notPassed, ...counts } = value;
  assert.deepEqual(counts, { pass: 1, skip: 1, todo: 0, cancelled: 0, fail: 4, nested: 1 });
  const rows = [
    ['a.test.mjs', 'fails', 0, 'fail'],
    ['a.test.mjs', 'suite', 0, 'fail'],
    ['a.test.mjs', 'nested fails', 1, 'fail'],
    ['a.test.mjs', 'skipped', 0, 'skip'],
    ['sub/b.test.mjs', 'sub/b.test.mjs', 0, 'unloaded'],
  ];
  const asSet = (list) => list.map((row) => JSON.stringify(row)).sort();
  assert.deepEqual(asSet(notPassed), asSet(rows));
  assert.ok(text.includes('nested%20fails'), text);
  assert.ok(text.includes('"notPassed":[['), `the field keeps its readable punctuation: ${text}`);
  assert.equal(text.includes('\\'), false, `the field holds no backslash: ${text}`);
  assert.doesNotMatch(text, /\s/);
  assert.equal(lines.length, 2, 'the receipt and its reasons line');
  const reasons = REASONS.exec(lines[1] ?? '');
  assert.ok(reasons, `the receipt must be followed by its reasons line: ${lines[1]}`);
  const pairs = JSON.parse(reasons[1]);
  assert.equal(pairs.length, notPassed.length, 'one reason per row, in row order');
  assert.deepEqual(pairs[notPassed.findIndex(([, name]) => name === 'fails')], ['ERR_ASSERTION', 'fails on purpose']);
  assert.deepEqual(parsedTests(lines[0]), value);
  assert.deepEqual(readdirSync(parent), [], 'the run folder must be gone');

  // A report path that a test turned into a directory: the run is unread and keeps its exit result.
  writeFileSync(join(dir, 'p.test.mjs'), [
    "import { test } from 'node:test';",
    "import { mkdirSync, rmSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import { join } from 'node:path';",
    "test('replaces the report', () => {",
    "  const report = join(tmpdir(), 'run-log-tests.json');",
    '  rmSync(report, { force: true });',
    '  mkdirSync(report);',
    '});',
    '',
  ].join('\n'));
  /** @type {NodeJS.ProcessEnv} */
  const plainEnv = { ...TEST_ENV, TMPDIR: parent, TMP: parent, TEMP: parent };
  delete plainEnv.NODE_TEST_CONTEXT;
  const replacedRun = run(dir, ['directory report', '--', process.execPath, '--test', 'p.test.mjs'], { env: plainEnv });
  const replacedReceipt = readFileSync(join(dir, '.claude', 'worklog', 'job_42.md'), 'utf8').trimEnd().split('\n').findLast((entry) => entry.startsWith('- ')) ?? '';
  assert.deepEqual([replacedRun.status, / \| (exit \d+) \| /.exec(replacedReceipt)?.[1], testsField(replacedReceipt).text], [0, 'exit 0', 'unread'], `${replacedRun.stdout}${replacedRun.stderr}`);
  assert.equal(replacedRun.stderr.split('\n').filter((entry) => entry.startsWith('run-log: test outcomes unread:')).length, 1, replacedRun.stderr);

  // A report replaced after run-log verified it is no longer that report, so strict mode counts it as a leftover.
  withDir((caseDir) => {
    let folder;
    let swapped = false;
    const replaced = withFsMock(t, 'readdirSync', (original, path, ...rest) => {
      if (!swapped && folder && at(path, folder)) {
        swapped = true;
        writeReport(join(folder, 'replacement.json'), PASSING_REPORT);
        renameSync(join(folder, 'replacement.json'), join(folder, 'run-log-tests.json'));
      }
      return Reflect.apply(original, fs, [path, ...rest]);
    }, () => outcomesRun(caseDir, INSTRUMENTED, {
      result: { status: 0 },
      env: { ...withoutHostNpm(TEST_ENV), RUN_LOG_TEMP: 'strict' },
      plant: (report, runFolder) => {
        writeReport(report, PASSING_REPORT);
        folder = resolve(runFolder);
      },
    }));
    assert.equal(replaced.exitCode, 1, replaced.stderr);
    assert.match(replaced.stderr, /run-log-tests\.json/);
    assert.equal(outcomeOf(replaced.receipt), 'exit 1');
    assert.ok(swapped, "the mock must reach run-log's listing of the run folder");
  });
});

test('a run whose outcomes cannot be read records them as unread and keeps its exit result', (t) => {
  withDir((dir) => {
    let count = 0;
    const caseDir = () => {
      const made = join(dir, `case-${count++}`);
      mkdirSync(made);
      return made;
    };
    const plantValid = (report) => writeReport(report, PASSING_REPORT);

    for (const [command, extra] of /** @type {[string[], NodeJS.ProcessEnv?][]} */ ([
      [['npm', 'run', 'lint']],
      [['node', '--test', '--test-reporter=tap', 'x.test.mjs']],
      [['node', '--test', 'x.test.mjs'], { NODE_OPTIONS: '--test-reporter=tap' }],
      [['node', '-e', 'process.exit(1)']],
      [['deno', '--test', 'x.test.mjs']],
      [['node', '--test', '--test_reporter=tap', 'x.test.mjs']],
      [['node', '--test', 'x.test.mjs'], { NODE_OPTIONS: '--test_reporter=tap' }],
      [['node', '--test', '--test-isolation=none', 'x.test.mjs']],
      [['node', '--test', '--experimental-test-isolation=none', 'x.test.mjs']],
      [['node', '--test', '--test-isolation', 'none', 'x.test.mjs']],
      [['node', '--test', 'x.test.mjs'], { NODE_OPTIONS: '"--test-reporter=tap"' }],
      [['node', '--test', 'x.test.mjs'], { NODE_OPTIONS: '"--test-isolation=none"' }],
      // An empty quoted pair adds no token, so the option and its value stay adjacent.
      [['node', '--test', 'x.test.mjs'], { NODE_OPTIONS: '--test-isolation "" none' }],
    ])) {
      const name = `${command.join(' ')}${extra ? ` with NODE_OPTIONS ${extra.NODE_OPTIONS}` : ''}`;
      const r = outcomesRun(caseDir(), command, { plant: plantValid, ...(extra && { env: { ...withoutHostNpm(TEST_ENV), ...extra } }) });
      assert.deepEqual(started(r.calls), [[command[0], command.slice(1)]], `${name} must be spawned exactly as written`);
      assertKept(r, { status: 1 }, name);
      assert.equal(testsField(r.receipt).text, 'unread', name);
      assert.equal(r.stderr, '', name);
    }

    const alternateDir = caseDir();
    // Not normalised: only the basename rule recognises this spelling of a path to Node.
    const alternate = `${alternateDir}/bin/./${process.platform === 'win32' ? 'node.exe' : 'node'}`;
    assert.notEqual(alternate, process.execPath);
    // The title filter merely names the isolation option: it is an ordinary argument, so the command is instrumented.
    const filtered = [process.execPath, '--test', '--test-name-pattern=--test-isolation=none', 'x.test.mjs'];
    // A quoted option value holding the isolation option's spelling is one NODE_OPTIONS token, not that option.
    const quotedPattern = { NODE_OPTIONS: '--test-name-pattern="a --test-isolation=none b"' };
    // Only a literal space ends a NODE_OPTIONS token: tabs stay inside one, so this is a single pattern value.
    const tabbedPattern = { NODE_OPTIONS: '--test-name-pattern=alpha\t"--test-isolation=none"\tbeta' };
    for (const [command, where, extra] of /** @type {[string[], string, NodeJS.ProcessEnv?][]} */ ([[INSTRUMENTED, caseDir()], [[alternate, '--test', 'x.test.mjs'], alternateDir], [filtered, caseDir()], [INSTRUMENTED, caseDir(), quotedPattern], [INSTRUMENTED, caseDir(), tabbedPattern]])) {
      const r = outcomesRun(where, command, { plant: plantValid, ...(extra && { env: { ...withoutHostNpm(TEST_ENV), ...extra } }) });
      const [call] = r.calls.filter(({ file }) => file !== 'git');
      const folder = /** @type {{ env: NodeJS.ProcessEnv }} */ (call.options).env.TMPDIR ?? '';
      assert.deepEqual([call.file, call.args], [command[0], [
        '--test-reporter=spec',
        '--test-reporter-destination=stdout',
        `--test-reporter=${pathToFileURL(SCRIPT).href}?report=${encodeURIComponent(join(folder, 'run-log-tests.json'))}`,
        '--test-reporter-destination=stdout',
        ...command.slice(1),
      ]], `${command[0]} must be instrumented`);
      assertKept(r, { status: 1 }, command[0]);
      assert.deepEqual(testsField(r.receipt).value, PASSING_REPORT, command[0]);
      assert.equal(r.stderr, '', command[0]);
    }

    assert.ok(Buffer.byteLength(`\`${JSON.stringify(fourColumns(THIRTY_ROWS))}\``) <= 8192, 'the thirty rows as backticked JSON must fit 8192 bytes');
    assert.ok(Buffer.byteLength(encoded(fourColumns(THIRTY_ROWS))) > 8192, 'the thirty rows must encode past 8192 bytes');
    /** @type {{ name: string, cause: string, link?: string, setup?: (d: string) => void, plant?: (report: string, folder: string, d: string) => void, result?: { status: number | null, signal?: string }, mock?: 'report' | 'folder', check?: (d: string, r: { stderr: string, lines: string[] }) => void }[]} */
    const unread = [
      { name: 'no report', cause: 'the report could not be read (ENOENT)' },
      { name: 'a killed run', cause: 'the command ended without an exit code', plant: plantValid, result: { status: null, signal: 'SIGKILL' } },
      { name: 'a report that is not JSON', cause: 'the report is not JSON', plant: (report) => writeFileSync(report, 'not json\n') },
      { name: 'a broken report', cause: 'the reporter could not summarise the run', plant: (report) => writeFileSync(report, '{"broken":true}\n') },
      { name: 'a report of null', cause: 'the outcomes are not an object', plant: (report) => writeReport(report, null) },
      { name: 'a report whose skip count disagrees with its rows', cause: 'an outcome count disagrees with its rows', plant: (report) => writeReport(report, { ...PASSING_REPORT, notPassed: [['x.test.mjs', 'skipped', 0, 'skip', '', '']] }) },
      { name: 'a symbolic link at the report path', cause: 'the report is not a single-link regular file', link: 'file', setup: (d) => writeReport(join(d, 'outside.json'), PASSING_REPORT),
        plant: (report, _folder, d) => symlinkSync(join(d, 'outside.json'), report, 'file') },
      { name: 'a report with a second hard link', cause: 'the report is not a single-link regular file', link: 'hard', plant: (report, _folder, d) => {
        plantValid(report);
        linkSync(report, join(d, 'second-link.json'));
      } },
      { name: 'a run folder whose inode now holds a non-directory', cause: 'the run folder was replaced', mock: 'folder' },
      { name: 'a run folder replaced by a different real directory', cause: 'the run folder was replaced', plant: (report, folder) => {
        renameSync(folder, `${folder}.moved`);
        t.after(() => rmSync(`${folder}.moved`, { recursive: true, force: true }));
        mkdirSync(folder);
        plantValid(report);
      } },
      { name: 'a run folder replaced by a directory link', cause: 'the run folder was replaced', link: 'junction', setup: (d) => {
        mkdirSync(join(d, 'outside'));
        writeReport(join(d, 'outside', 'run-log-tests.json'), PASSING_REPORT);
      }, plant: (_report, folder, d) => {
        renameSync(folder, `${folder}.moved`);
        t.after(() => rmSync(`${folder}.moved`, { recursive: true, force: true }));
        symlinkSync(join(d, 'outside'), folder, 'junction');
      }, check: (d) => assert.equal(readFileSync(join(d, 'outside', 'run-log-tests.json'), 'utf8'), `${JSON.stringify(PASSING_REPORT)}\n`, 'the sentinel report must survive') },
      { name: 'a report swapped just before it is opened', cause: 'the report changed as it was opened', mock: 'report' },
      { name: 'a report past the size limit', cause: 'the report is over 1048576 bytes', plant: (report) => {
        writeFileSync(report, '');
        truncateSync(report, 1048577);
      }, check: (_d, r) => assert.match(r.stderr, /1048576 bytes/) },
      { name: 'thirty failing rows whose field passes 8192 bytes', cause: 'the recorded outcomes are over 8192 bytes', plant: (report) => writeReport(report, THIRTY_ROWS),
        check: (_d, r) => assert.equal(r.lines.some((line) => REASONS.test(line)), false, 'an unread field has no reasons line') },
    ];
    const refused = { file: linkRefused(dir, 'file'), hard: linkRefused(dir, 'hard'), junction: linkRefused(dir, 'junction') };
    for (const { name, cause, link, setup, plant = () => {}, result = { status: 1 }, mock, check } of unread) {
      if (link && refused[link]) {
        t.diagnostic(`skipped ${name}: ${refused[link]}`);
        continue;
      }
      const d = caseDir();
      setup?.(d);
      let target;
      let swapped = false;
      let runCase;
      if (mock === 'report') {
        runCase = () => withFsMock(t, 'openSync', (original, path, ...rest) => {
          if (!swapped && target && at(path, target)) {
            swapped = true;
            writeReport(join(dirname(target), 'other.json'), { ...PASSING_REPORT, pass: 7 });
            renameSync(join(dirname(target), 'other.json'), target);
          }
          return Reflect.apply(original, fs, [path, ...rest]);
        }, () => outcomesRun(d, INSTRUMENTED, { plant: (report) => {
          plantValid(report);
          target = resolve(report);
        } }));
      } else if (mock === 'folder') {
        runCase = () => withFsMock(t, 'lstatSync', (original, path, ...rest) => {
          const stats = Reflect.apply(original, fs, [path, ...rest]);
          if (swapped || !target || !at(path, target)) return stats;
          swapped = true;
          return Object.assign(stats, { isDirectory: () => false });
        }, () => outcomesRun(d, INSTRUMENTED, { plant: (report, folder) => {
          plantValid(report);
          target = resolve(folder);
        } }));
      } else {
        runCase = () => outcomesRun(d, INSTRUMENTED, { plant: (report, folder) => plant(report, folder, d), result });
      }
      let r;
      assert.doesNotThrow(() => {
        r = runCase();
      }, `${name}: run-log returns`);
      if (mock === 'report') assert.ok(swapped, "the mock must reach run-log's open of the report");
      if (mock === 'folder') assert.ok(swapped, "the mock must reach run-log's lookup of the run folder");
      assertKept(r, result, name);
      assert.equal(testsField(r.receipt).text, 'unread', name);
      assert.equal(r.stderr, `run-log: test outcomes unread: ${cause}\n`, name);
      check?.(d, r);
    }
  });
});

test('a failure message reaches only the local reasons line', (t) => {
  withDir((dir) => {
    const token = 'lin_api_SYNTHETIC0000';
    const message = `token ${token} {{STOP_CONDITION}}`;
    const title = 'Re-prove your own test {{STOP_CONDITION}} \ud800';
    let count = 0;
    const checkout = () => {
      const root = join(dir, `repo-${count}`);
      const outside = join(dir, `outside-${count++}`);
      const worklog = join(root, '.claude', 'worklog');
      mkdirSync(worklog, { recursive: true });
      mkdirSync(outside);
      return { root, outside, worklog, moved: join(root, '.claude', 'worklog-moved'), log: join(worklog, 'detached.md') };
    };
    const failing = (root) => ({ ...PASSING_REPORT, pass: 0, fail: 1, notPassed: [[join(root, 'x.test.mjs'), title, 0, 'fail', token, message]] });
    // Git answers that the log is ignored, as it is in a checkout; a case replaces `git` or `env`.
    /** @type {SpawnStub} */
    const ignored = (file, args) => (args[0] === 'check-ignore' ? { status: 0, stdout: `${args.at(-1)}\n` } : notFound());
    /** @param {string} root @param {{ git?: SpawnStub, env?: NodeJS.ProcessEnv }} [options] */
    const failingRun = (root, { git = ignored, env } = {}) => outcomesRun(root, INSTRUMENTED, { git, ...(env && { env }), plant: (report) => writeReport(report, failing(root)) });

    const plain = checkout();
    const r = failingRun(plain.root);
    const field = testsField(r.receipt);
    assert.deepEqual(field.value.notPassed, [['x.test.mjs', title, 0, 'fail']], 'JSON.parse(decodeURIComponent(field)) gives the title back');
    for (const [where, text] of [['the receipt', r.receipt], ['output.log', r.stdout], ['output.error', r.stderr]]) {
      assert.equal(text.includes(token), false, `${where} must not hold the failure message`);
      assert.equal(text.includes('{{'), false, `${where} must not hold a template slot`);
    }
    assert.equal(r.stdout, `${r.receipt}\n`, 'output.log prints the receipt only');
    assert.equal(r.lines.length, 2, 'the receipt and its reasons line');
    const reasons = REASONS.exec(r.lines[1] ?? '');
    assert.ok(reasons, `the receipt must be followed by its reasons line: ${r.lines[1]}`);
    assert.deepEqual(JSON.parse(reasons[1]), [[token, message]]);

    // The reasons line is one append that must write every byte, and only where Git says the log is ignored and untracked.
    const GATE = 'run-log: reasons line not written (the log is not a Git-ignored file)\n';
    let prefix;
    let reached = 0;
    const shortThen = (after) => (original, fd, data, ...rest) => {
      if (prefix === undefined && String(data).includes('reasons:')) {
        reached++;
        const offset = typeof rest[0] === 'number' ? rest[0] : 0;
        if (typeof data === 'string') {
          prefix = data.slice(0, 10);
          Reflect.apply(original, fs, [fd, prefix]);
        } else {
          prefix = data.subarray(offset, offset + 10).toString();
          Reflect.apply(original, fs, [fd, data, offset, 10]);
        }
        return 10;
      }
      return prefix === undefined ? Reflect.apply(original, fs, [fd, data, ...rest]) : after(original, fd, data, ...rest);
    };
    const observe = (c, result) => ({ stderr: result.stderr, stdout: result.stdout, log: readFileSync(c.log, 'utf8') });
    const shortCheckout = checkout();
    const shortWrite = observe(shortCheckout, withFsMock(t, 'writeSync', shortThen((original, fd, data, ...rest) => Reflect.apply(original, fs, [fd, data, ...rest])), () => failingRun(shortCheckout.root)));
    prefix = undefined;
    const errorCheckout = checkout();
    const prefixThenError = observe(errorCheckout, withFsMock(t, 'writeSync', shortThen(() => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); }), () => failingRun(errorCheckout.root)));
    const errorPrefix = prefix;
    // A close of the log's own descriptor that fails with EIO once, after the descriptor really closes.
    const closeFailsOnce = (c, fn) => {
      let logFd;
      let failed = 0;
      const result = withFsMock(t, 'openSync', (original, path, ...rest) => {
        const fd = Reflect.apply(original, fs, [path, ...rest]);
        if (at(path, c.log)) logFd = fd;
        return fd;
      }, () => withFsMock(t, 'closeSync', (original, fd, ...rest) => {
        Reflect.apply(original, fs, [fd, ...rest]);
        if (failed || fd !== logFd) return;
        failed++;
        throw Object.assign(new Error('input/output error'), { code: 'EIO' });
      }, fn));
      assert.equal(failed, 1, "the mock must reach run-log's close of the log's descriptor");
      return result;
    };
    prefix = undefined;
    const closeCheckout = checkout();
    const prefixThenClose = observe(closeCheckout, closeFailsOnce(closeCheckout, () => withFsMock(t, 'writeSync', shortThen(() => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); }), () => failingRun(closeCheckout.root))));
    const closePrefix = prefix;
    const wholeCheckout = checkout();
    const wholeThenClose = observe(wholeCheckout, closeFailsOnce(wholeCheckout, () => failingRun(wholeCheckout.root)));
    const noGitCheckout = checkout();
    const noGit = observe(noGitCheckout, failingRun(noGitCheckout.root, { git: notFound }));
    const trackedCheckout = checkout();
    spawnSync('git', ['init', '-q'], { cwd: trackedCheckout.root });
    writeFileSync(join(trackedCheckout.root, '.gitignore'), '.claude/worklog/\n');
    writeFileSync(trackedCheckout.log, '');
    const forced = spawnSync('git', ['add', '-f', '.claude/worklog/detached.md'], { cwd: trackedCheckout.root, encoding: 'utf8' });
    assert.equal(forced.status, 0, forced.stderr);
    const indexKeys = [];
    const tracked = observe(trackedCheckout, failingRun(trackedCheckout.root, {
      git: (file, args, options) => {
        if (args[0] !== 'check-ignore') return notFound();
        indexKeys.push(...Object.keys(/** @type {{ env?: NodeJS.ProcessEnv }} */ (options).env ?? {}).filter((key) => key.toUpperCase() === 'GIT_INDEX_FILE'));
        return spawnSync('git', args, { ...options, cwd: trackedCheckout.root });
      },
      env: { ...withoutHostNpm(TEST_ENV), GIT_INDEX_FILE: join(trackedCheckout.root, 'alternate-index'), git_Index_File: join(trackedCheckout.root, 'alternate-index') },
    }));
    assert.deepEqual(indexKeys, [], 'no spelling of the Git index variable may reach the ignore check');
    // Windows names environment variables case-insensitively, so any spelling of the Git index variable reaches Git.
    const spelledCheckout = checkout();
    const spelled = process.platform === 'win32' ? [(() => {
      spawnSync('git', ['init', '-q'], { cwd: spelledCheckout.root });
      writeFileSync(join(spelledCheckout.root, '.gitignore'), '.claude/worklog/\n');
      writeFileSync(spelledCheckout.log, '');
      const added = spawnSync('git', ['add', '-f', '.claude/worklog/detached.md'], { cwd: spelledCheckout.root, encoding: 'utf8' });
      assert.equal(added.status, 0, added.stderr);
      return observe(spelledCheckout, failingRun(spelledCheckout.root, {
        git: (file, args, options) => (args[0] === 'check-ignore' ? spawnSync('git', args, { ...options, cwd: spelledCheckout.root }) : notFound()),
        env: { ...withoutHostNpm(TEST_ENV), git_Index_File: join(spelledCheckout.root, 'alternate-index') },
      }));
    })()] : [];
    assert.equal(reached, 3, "the mock must reach run-log's append of the reasons line");
    const receiptOf = (observed) => observed.log.split('\n')[0];
    const alone = (observed) => ({ stderr: GATE, stdout: `${receiptOf(observed)}\n`, log: `${receiptOf(observed)}\n` });
    assert.deepEqual([shortWrite, prefixThenError, prefixThenClose, wholeThenClose, noGit, tracked, ...spelled], [
      { stderr: '', stdout: `${receiptOf(shortWrite)}\n`, log: `${receiptOf(shortWrite)}\n${r.lines[1]}\n` },
      { stderr: 'run-log: could not write receipt (ENOSPC)\n', stdout: '', log: errorPrefix },
      { stderr: 'run-log: could not write receipt (ENOSPC)\n', stdout: '', log: closePrefix },
      { stderr: 'run-log: could not write receipt (EIO)\n', stdout: '', log: `${receiptOf(wholeThenClose)}\n${r.lines[1]}\n` },
      alone(noGit),
      alone(tracked),
      ...spelled.map((observed) => alone(observed)),
    ], 'a short write is finished, a failure after a partial write is not papered over, a close failure hides neither a partial write nor a failed write, and the reasons line needs Git to confirm an ignored, untracked log');

    const swapToLink = (c) => {
      renameSync(c.worklog, c.moved);
      symlinkSync(c.outside, c.worklog, 'junction');
    };
    const refused = { file: linkRefused(dir, 'file'), hard: linkRefused(dir, 'hard'), junction: linkRefused(dir, 'junction') };
    const unsafe = [
      { name: 'a worklog folder swapped for a link at its first lookup', link: 'junction', stderr: (c) => `${c.worklog} is not a real directory`, run: (c) => {
        let swapped = false;
        const exclusive = [];
        const result = withFsMock(t, 'lstatSync', (original, path, ...rest) => {
          if (!swapped && at(path, c.worklog)) {
            swapped = true;
            swapToLink(c);
          }
          return Reflect.apply(original, fs, [path, ...rest]);
        }, () => withFsMock(t, 'openSync', (original, path, flags, ...rest) => {
          if (at(path, c.log) && typeof flags === 'number' && (flags & fs.constants.O_EXCL) !== 0) exclusive.push(flags);
          return Reflect.apply(original, fs, [path, flags, ...rest]);
        }, () => failingRun(c.root)));
        assert.ok(swapped, "the mock must reach run-log's lookup of the worklog folder");
        assert.deepEqual(exclusive, [], `${c.log} must not be opened for exclusive creation through the swapped folder`);
        return result;
      } },
      { name: 'a worklog folder swapped for a link as the absent log opens', link: 'junction', stderr: (c) => `${c.worklog} is not a real directory`, run: (c) => {
        let swapped = false;
        const result = withFsMock(t, 'openSync', (original, path, ...rest) => {
          if (!swapped && at(path, c.log)) {
            swapped = true;
            swapToLink(c);
          }
          return Reflect.apply(original, fs, [path, ...rest]);
        }, () => failingRun(c.root));
        assert.ok(swapped, "the mock must reach run-log's open of the log");
        return result;
      } },
      { name: 'a worklog folder replaced by a new real folder as the absent log opens', stderr: (c) => `${c.worklog} was replaced`, run: (c) => {
        let swapped = false;
        const result = withFsMock(t, 'openSync', (original, path, ...rest) => {
          if (!swapped && at(path, c.log)) {
            swapped = true;
            renameSync(c.worklog, c.moved);
            mkdirSync(c.worklog);
          }
          return Reflect.apply(original, fs, [path, ...rest]);
        }, () => failingRun(c.root));
        assert.ok(swapped, "the mock must reach run-log's open of the log");
        return result;
      } },
      // Windows refuses to move a folder that holds an open file, so there the move cannot happen.
      { name: 'a .claude folder moved away behind a link to it after the log opens', link: 'junction', windows: false, stderr: (c) => `${join(c.root, '.claude')} is not a real directory`, run: (c) => {
        let swapped = false;
        const result = withFsMock(t, 'openSync', (original, path, ...rest) => {
          const fd = Reflect.apply(original, fs, [path, ...rest]);
          if (!swapped && at(path, c.log)) {
            swapped = true;
            renameSync(join(c.root, '.claude'), join(c.outside, 'claude'));
            symlinkSync(join(c.outside, 'claude'), join(c.root, '.claude'), 'junction');
          }
          return fd;
        }, () => failingRun(c.root));
        assert.ok(swapped, "the mock must reach run-log's open of the log");
        return result;
      } },
      { name: 'a log created as the absent log opens', stderr: () => 'EEXIST', run: (c) => {
        let swapped = false;
        const result = withFsMock(t, 'openSync', (original, path, ...rest) => {
          if (!swapped && at(path, c.log)) {
            swapped = true;
            writeFileSync(c.log, '');
          }
          return Reflect.apply(original, fs, [path, ...rest]);
        }, () => failingRun(c.root));
        assert.ok(swapped, "the mock must reach run-log's open of the log");
        return result;
      } },
      { name: 'a log hard-linked to an outside file', link: 'hard', stderr: (c) => `${c.log} is not a single-link regular file`, run: (c) => {
        writeFileSync(join(c.outside, 'target.md'), '');
        linkSync(join(c.outside, 'target.md'), c.log);
        return failingRun(c.root);
      } },
      { name: 'a log that is a symbolic link to an outside file', link: 'file', stderr: (c) => `${c.log} is not a single-link regular file`, run: (c) => {
        writeFileSync(join(c.outside, 'target.md'), '');
        symlinkSync(join(c.outside, 'target.md'), c.log, 'file');
        return failingRun(c.root);
      } },
    ];
    for (const { name, link, windows = true, stderr, run: runCase } of unsafe) {
      if (link && refused[link]) {
        t.diagnostic(`skipped ${name}: ${refused[link]}`);
        continue;
      }
      if (!windows && process.platform === 'win32') {
        t.diagnostic(`skipped ${name}: Windows refuses to move a folder that holds an open file`);
        continue;
      }
      const c = checkout();
      const kept = runCase(c);
      assert.equal(testsField(kept.receipt).value.fail, 1, `${name}: the receipt keeps its field`);
      assert.deepEqual(kept.lines, [kept.receipt], `${name}: the log must hold the receipt alone`);
      assert.equal(existsSync(join(c.moved, 'detached.md')), false, `${name}: the original worklog folder must gain no log`);
      assert.equal(kept.stderr, `run-log: reasons line not written (${stderr(c)})\n`, name);
      assert.equal(kept.stdout, `${kept.receipt}\n`, name);
    }
    assert.match(field.text, /^[A-Za-z0-9\-_.!~*'()":,[\]%]*$/, 'the field holds no whitespace and no backslash');
  });
});

test('parseReceipt reads receipts with and without a tests field and refuses a malformed one', () => {
  const head = 'a'.repeat(40);
  const line = (tests) => `- 2026-11-22T10:00:00.000Z | focused | \`["node","--test","a.test.mjs"]\` | exit 1 | completed=2026-11-22T10:00:01.000Z | elapsedMs=12 | rerunReason=\`null\` | temp=empty | ${tests === undefined ? '' : `tests=${tests} | `}scope=root | head=${head} tree=clean diff=none`;
  assert.equal(parsedTests(line(undefined)), null, 'a receipt without the field reads tests: null');
  assert.equal(parsedTests(line('unread')), 'unread');
  const valid = {
    pass: 2, skip: 1, todo: 1, cancelled: 1, fail: 2, nested: 2,
    notPassed: [
      ['a.test.mjs', 'skipped', 0, 'skip'],
      ['a.test.mjs', 'later {braced} \\title', 0, 'todo'],
      ['a.test.mjs', 'child', 1, 'cancelled'],
      ['a.test.mjs', 'nested fails', 1, 'fail'],
      ['b.test.mjs', 'b.test.mjs', 0, 'unloaded'],
    ],
  };
  const validField = encoded(valid);
  assert.deepEqual(parsedTests(line(validField)), valid);
  assert.deepEqual(parseReceipt(line(encoded(valid)))?.command, ['node', '--test', 'a.test.mjs']);

  const withFirstRow = (row) => ({ ...valid, notPassed: [row, ...valid.notPassed.slice(1)] });
  const summary = (counts, notPassed) => ({ pass: 0, skip: 0, todo: 0, cancelled: 0, fail: 0, nested: 0, ...counts, notPassed });
  const refused = [
    ['bad JSON', '`{"pass":1`'],
    ['an unquoted field', 'garbage'],
    ['a field that is not an object', encoded([])],
    ['a missing key', encoded(Object.fromEntries(Object.entries(valid).filter(([key]) => key !== 'nested')))],
    ['an extra key', encoded({ ...valid, extra: 0 })],
    ['a negative count', encoded({ ...valid, pass: -1 })],
    ['a fractional count', encoded({ ...valid, pass: 1.5 })],
    ['an unsafe count', encoded({ ...valid, pass: 2 ** 53 })],
    ['a count that is a string', encoded({ ...valid, pass: '2' })],
    ['a row of three columns', encoded(withFirstRow(['a.test.mjs', 'skipped', 0]))],
    ["a row in the report's six-column form", encoded(withFirstRow(['a.test.mjs', 'skipped', 0, 'skip', '', '']))],
    ['a row whose file is not a string', encoded(withFirstRow([7, 'skipped', 0, 'skip']))],
    ['a row whose name is not a string', encoded(withFirstRow(['a.test.mjs', 7, 0, 'skip']))],
    ['a row with negative nesting', encoded(withFirstRow(['a.test.mjs', 'skipped', -1, 'skip']))],
    ['a row with fractional nesting', encoded(withFirstRow(['a.test.mjs', 'skipped', 0.5, 'skip']))],
    ['a row with an unknown outcome', encoded({ ...valid, notPassed: [...valid.notPassed, ['a.test.mjs', 'passes', 0, 'pass']] })],
    ['skip 0 with a skip row', encoded({ ...valid, skip: 0 })],
    ['todo 2 with one todo row', encoded({ ...valid, todo: 2 })],
    ['cancelled 0 with a cancelled row', encoded({ ...valid, cancelled: 0 })],
    ['fail not counting the unloaded row', encoded({ ...valid, fail: 1 })],
    ['nested 0 with a nesting-1 fail row', encoded(summary({ fail: 1, nested: 0 }, [['a.test.mjs', 'nested fails', 1, 'fail']]))],
    ['two top-level fail rows with pass 0 and nested 1', encoded(summary({ fail: 2, nested: 1 }, [['a.test.mjs', 'one', 0, 'fail'], ['a.test.mjs', 'two', 0, 'fail']]))],
    ['an unloaded row nested above 0', encoded(summary({ fail: 1, nested: 1 }, [['b.test.mjs', 'b.test.mjs', 1, 'unloaded']]))],
    ['a raw space in place of %20', validField.replace('%20', ' ')],
    ['a raw backslash in place of %5C', validField.replace('%5C', '\\')],
    ['a raw brace in place of %7B', validField.replace('%7B', '{')],
    ['a malformed escape in place of %20', validField.replace('%20', '%E0%A4')],
    ['the thirty-row field past 8192 bytes', encoded(fourColumns(THIRTY_ROWS))],
  ];
  for (const [name, tests] of refused) assert.equal(parseReceipt(line(tests)), null, name);
});
