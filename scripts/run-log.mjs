// run-log.mjs — run a command and append what happened to the branch's work log.
//
//   node scripts/run-log.mjs <label words> -- <command> [args...]
//
// The label is plain unquoted words; the first bare `--` ends it.
//
// The log lives at .claude/worklog/<branch>.md (gitignored, machine-local). Each line records
// the time, the label, the exact argument vector, the exit code the command actually returned, and
// the git state it ran against, so the evidence section of a pull request can quote lines a script
// wrote rather than lines a model asserted. A command that could not be started at all is
// logged as `spawn failed (<code>)` and exits 127, so it can never read as a red run.
// On Windows a `.cmd` shim cannot start without a shell, so bare `npm`/`npx` are started through the
// running Node and the npm CLI the first `npm.cmd`/`npx.cmd` on PATH would pick, the one under npm's
// global prefix when it exists, else the one beside the shim; the receipt still records the command as written.
// No other shim is resolved: a package binary such as `eslint` is run as `npx <binary>`, and a bare one is a
// spawn failure there.
// The state field `head=<H> tree=<T> diff=<D>` is sampled before and after the command: H is the commit, or
// `<before>-><after>` when it moved; T is `clean` only when both samples were clean against a known
// commit, `dirty` when either had changes (untracked files included), and `unknown` otherwise, so an
// unreadable state never reads as clean. D fingerprints the uncommitted changes, staged or not, and
// untracked files by content (gitignored files excluded): `none` for a clean tree, `unknown` when T is
// `unknown` or git could not be read, else 16 hex characters, `<before>-><after>` when they differ. D is the tree
// id of a throwaway copy of the index with everything added, so the real index and working tree stay untouched.
// It fingerprints raw bytes: no line-ending or filter conversion applies.
// The fixed `scope=root` field immediately before state means the command cwd and the successfully read Git
// top-level resolve to the same physical path; otherwise `scope=unknown` prevents receipt reuse.
// Hooks reuse applicable root-scoped local receipts; the script keeps no separate state between runs.
// Child start/completion are UTC; elapsedMs uses a monotonic clock and excludes Git snapshots.
// RUN_LOG_RERUN_REASON is explicit caller context, never inferred from the log.
// The command runs with TMPDIR, TMP and TEMP set to a run folder of its own (run-folder.mjs names it). Afterwards
// run-log stops (on Linux) every process still carrying that folder, removes it and records `temp=<state>` before
// scope: `empty`, `cleared-<E>` (E top-level entries removed), either followed by `-stopped-<P>` when P processes
// were stopped and by `-unchecked` where no process scan exists; `failed-<CODE>` when the folder or a process
// carrying it was kept; `unavailable-<CODE>` when no folder could be made and the command ran with the inherited
// environment. A command that exited 0 exits 1 instead when the state is failed or unavailable, or when
// RUN_LOG_TEMP=strict and it left anything (any state but `empty` and `empty-unchecked`); the leftovers are named and
// the receipt then reads `exit 1`. Strict mode also turns Node's compile cache off unless NODE_COMPILE_CACHE names
// its location, since the cache would otherwise land in the run folder.
// The command-line entry block's SIGINT and SIGHUP recorders, registered before preparation starts, keep the logger
// alive through an interrupt. An interrupt during preparation stops the run before the command: one that ends a Git
// call of preparation, whether it reached the whole process group, such as a terminal's Ctrl-C, or that Git call
// alone, ends preparation, and one reaching the logger alone is seen one event-loop turn after preparation. Either way
// the logger removes what it made, starts no command, writes no receipt and ends by that signal. One arriving after
// that turn and before the command starts, or while the command runs, lets the command run to its end; the logger
// clears the folder and writes the receipt, then ends by that signal. SIGTERM keeps its default.
// Importing the module runs nothing: `main` returns `{ exitCode, signal }`, and only the command line exits or
// re-raises the signal, so a caller in the same process is never killed. A signal Node ignores, such as SIGPIPE,
// survives the re-raise, so the command line then exits with 128 plus the signal number instead.
// A plain `node --test` command (Node named `node`, `node.exe` on Windows, or this Node's own path, then `--test`, and no
// reporter of its own on the command line or in NODE_OPTIONS) also gets this module as a second reporter, writing one
// outcome report into the run folder. After the run, `tests=` before scope records `unread`, or a backticked JSON object
// of the totals and each test that did not pass as `[file, name, nesting, outcome]`, percent-encoded with no backslash,
// whitespace or brace so no handoff scan can match inside it and a paste cannot decode it. An injected run whose report
// fails a read or consistency check, or that ended without an exit code, reads `unread` with one stderr line; its exit
// result is unchanged. Each failure's code and first message line go only to an indented `  reasons:` line after the
// receipt, written only into a single-link regular log inside the checkout's own real worklog folder; otherwise the
// receipt is written alone.

import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, constants as fsConstants, copyFileSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, relative, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processesUsing, runFolderPrefix, stopProcesses } from './lib/run-folder.mjs';

// Output of a git command, or null when git is missing or the command fails.
function git(run, gitArgs) {
  const result = run('git', gitArgs, { encoding: 'utf8' });
  return result.error || result.status !== 0 ? null : result.stdout;
}

// 16 hex characters fingerprinting the working tree's content: the tree id git writes for a throwaway copy of the
// index after raw-policy adds. The real index and working tree are never touched, but loose blobs and trees reach the
// object store. Git itself decides names, modes and ignore rules, and staging cannot change the result.
// Raw bytes are hashed: the adds run with autocrlf off and the empty tree as attribute source, so no line-ending
// normalization applies. The empty tree id is read from git because it depends on the repository's hash algorithm.
// The empty tree switches off the repository's own .gitattributes only; a user-wide attributes file and
// .git/info/attributes still apply their conversions.
// Null when git cannot be read, and with git older than 2.41, which rejects --attr-source.
function fingerprint(run, env) {
  const indexPath = git(run, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])?.trim();
  if (!indexPath) return null;
  const emptyTree = run('git', ['hash-object', '-t', 'tree', '--stdin'], { encoding: 'utf8', input: '' });
  if (emptyTree.error || emptyTree.status !== 0) return null;
  let scratch;
  try {
    scratch = mkdtempSync(join(tmpdir(), 'run-log-index-'));
    const copy = join(scratch, 'index');
    if (existsSync(indexPath)) copyFileSync(indexPath, copy);
    const options = { encoding: 'utf8', env: { ...env, GIT_INDEX_FILE: copy } };
    const rawAdd = ['-c', 'core.autocrlf=false', `--attr-source=${emptyTree.stdout.trim()}`, 'add'];
    // Rehash normalized cached blobs before add-all can reuse them.
    if (run('git', [...rawAdd, '--renormalize', ':/'], options).status !== 0) return null;
    if (run('git', [...rawAdd, '-A'], options).status !== 0) return null;
    const tree = run('git', ['write-tree'], options);
    return tree.error || tree.status !== 0 ? null : tree.stdout.trim().slice(0, 16);
  } catch {
    return null;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

function snapshot(run, env) {
  const head = git(run, ['rev-parse', '--verify', 'HEAD'])?.trim();
  const status = git(run, ['status', '--porcelain', '--untracked-files=normal']);
  return {
    head: /^[0-9a-f]{40}$/.test(head) ? head : null,
    status,
    diff: status === '' ? 'none' : status === null ? null : fingerprint(run, env),
  };
}

function renderState(before, after) {
  let head = 'unknown';
  if (before.head && after.head) head = before.head === after.head ? before.head : `${before.head}->${after.head}`;
  let tree = 'unknown';
  let diff = 'unknown';
  if (head !== 'unknown' && before.status !== null && after.status !== null) {
    tree = before.status || after.status ? 'dirty' : 'clean';
    if (before.diff !== null && after.diff !== null) diff = before.diff === after.diff ? before.diff : `${before.diff}->${after.diff}`;
  }
  return `head=${head} tree=${tree} diff=${diff}`;
}

export const worklogFileName = (branch) => `${branch.replace(/[^A-Za-z0-9._-]+/g, '_')}.md`;

function worklogLocation(run, cwd) {
  const branch = git(run, ['branch', '--show-current'])?.trim() || 'detached';
  const root = git(run, ['rev-parse', '--show-toplevel'])?.trim();
  return { logFile: join(root || cwd, '.claude', 'worklog', worklogFileName(branch)), root };
}

const MAX_REPORT_BYTES = 1048576;
const REPORT_NAME = 'run-log-tests.json';
const OUTCOME_COUNTS = ['pass', 'skip', 'todo', 'cancelled', 'fail', 'nested'];
const ROW_OUTCOMES = ['skip', 'todo', 'cancelled', 'fail', 'unloaded'];

// The `node --test` reporter run-log injects: sums test:pass and test:fail events into one JSON line, `{"broken":true}`
// for an event it cannot read or a report that would pass MAX_REPORT_BYTES. It writes that line itself, new and
// exclusive, to the path its own URL's `report` query names and yields nothing, so a report that cannot be written
// leaves the run's output and exit result alone.
// eslint-disable-next-line require-yield -- Node requires a generator reporter; this one writes its own report file
export default async function* testOutcomes(source) {
  /** @type {{ pass: number, skip: number, todo: number, cancelled: number, fail: number, nested: number, notPassed: unknown[][] } | null} */
  let summary = { pass: 0, skip: 0, todo: 0, cancelled: 0, fail: 0, nested: 0, notPassed: [] };
  // Charged up front for the largest envelope, so the final line never passes the cap.
  let budget = MAX_REPORT_BYTES - 1 - Buffer.byteLength(JSON.stringify({ ...Object.fromEntries(OUTCOME_COUNTS.map((key) => [key, Number.MAX_SAFE_INTEGER])), notPassed: [] }));
  for await (const event of source) {
    if (!summary) continue;
    try {
      if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
      const { data } = event;
      const { name, nesting, file } = data;
      if (typeof name !== 'string' || typeof file !== 'string' || !Number.isSafeInteger(nesting) || nesting < 0) throw new Error('unreadable event');
      const error = event.type === 'test:fail' ? data.details.error : undefined;
      let outcome = 'fail';
      if (data.skip !== undefined) outcome = 'skip';
      else if (data.todo !== undefined) outcome = 'todo';
      else if (event.type === 'test:pass') outcome = 'pass';
      else if (['cancelledByParent', 'testAborted', 'testTimeoutFailure'].includes(error?.failureType)) outcome = 'cancelled';
      // A file that failed to load: its wrapper carries the child's own exit code and no entry file.
      else if (nesting === 0 && typeof error?.exitCode === 'number' && Object.hasOwn(error, 'exitCode') && !Object.hasOwn(data, 'entryFile')) outcome = 'unloaded';
      if (nesting > 0) summary.nested += 1;
      summary[outcome === 'unloaded' ? 'fail' : outcome] += 1;
      if (outcome === 'pass') continue;
      const cause = error?.cause;
      const code = typeof cause?.code === 'string' ? cause.code : error?.code ?? '';
      const text = typeof cause?.message === 'string' ? cause.message : error?.message ?? '';
      if (typeof code !== 'string') throw new Error('unreadable code');
      const firstLine = text.split(/\r?\n/)[0];
      const message = firstLine.length > 160 ? `${firstLine.slice(0, 160)}...` : firstLine;
      const row = [file, outcome === 'unloaded' ? file : name, nesting, outcome, code, message];
      // Raw bytes first, so an oversized row is never serialised.
      if ([file, row[1], code, message].reduce((sum, value) => sum + Buffer.byteLength(value), 0) > budget) throw new Error('over budget');
      budget -= Buffer.byteLength(JSON.stringify(row)) + 1;
      if (budget < 0) throw new Error('over budget');
      summary.notPassed.push(row);
    } catch {
      summary = null;
    }
  }
  try {
    writeFileSync(new URL(import.meta.url).searchParams.get('report') ?? '', `${summary ? JSON.stringify(summary) : '{"broken":true}'}\n`, { flag: 'wx' });
  } catch {
    // An unwritable report reads as unread; the run keeps its own result.
  }
}

// Why an outcome summary is not one the reporter could have written, or null when it is: shared by the report, whose
// rows add the code and message (`columns` 6), and the receipt field (`columns` 4).
function outcomeSummaryProblem(summary, columns) {
  if (summary === null || typeof summary !== 'object' || Array.isArray(summary)) return 'the outcomes are not an object';
  const keys = Object.keys(summary);
  if (keys.length !== OUTCOME_COUNTS.length + 1 || ![...OUTCOME_COUNTS, 'notPassed'].every((key) => keys.includes(key))) return 'the outcomes do not have exactly the expected keys';
  if (!OUTCOME_COUNTS.every((key) => Number.isSafeInteger(summary[key]) && summary[key] >= 0)) return 'an outcome count is not a non-negative integer';
  const rows = summary.notPassed;
  if (!Array.isArray(rows) || !rows.every((row) => Array.isArray(row) && row.length === columns && typeof row[0] === 'string' &&
      typeof row[1] === 'string' && Number.isSafeInteger(row[2]) && row[2] >= 0 && ROW_OUTCOMES.includes(row[3]) &&
      row.slice(4).every((value) => typeof value === 'string'))) return 'an outcome row has the wrong shape';
  if (rows.some(([, , nesting, outcome]) => outcome === 'unloaded' && nesting > 0)) return 'an unloaded row is nested';
  const rowsOf = (outcome) => rows.filter((row) => row[3] === outcome).length;
  if (['skip', 'todo', 'cancelled'].some((outcome) => summary[outcome] !== rowsOf(outcome)) ||
      summary.fail !== rowsOf('fail') + rowsOf('unloaded')) return 'an outcome count disagrees with its rows';
  const nestedRows = rows.filter((row) => row[2] > 0).length;
  if (summary.nested < nestedRows || summary.nested > nestedRows + summary.pass) return 'the nested count disagrees with the rows and passes';
  return null;
}

// A receipt line's decoded fields, or null when it is not a whole valid receipt of this writer. The command is decoded
// from the writer's final fixed fields, so permitted label delimiters cannot supply it; the label is what lies before them.
// `tests` is null for a receipt without the field, `"unread"`, or the decoded outcomes.
export function parseReceipt(line) {
  const receipt = /^- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \| (.*) \| `([^`]*)` \| (exit -?\d+|spawn failed \([^)]*\)|killed by [A-Z0-9]+) \| completed=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) \| elapsedMs=([0-9]+(?:\.[0-9]+)?(?:e[+-]?\d+)?) \| rerunReason=`([^`]*)` \| (?:temp=[A-Za-z0-9_-]+ \| )?(?:tests=(unread|`[A-Za-z0-9\-_.!~*'()":,[\]%]*`) \| )?scope=root \| head=(\S+) tree=(\S+) diff=(\S+)$/.exec(line);
  if (!receipt) return null;
  try {
    const command = JSON.parse(receipt[2]);
    const reason = JSON.parse(receipt[6]);
    if (!Array.isArray(command) || !command.every((arg) => typeof arg === 'string') ||
        !(reason === null || typeof reason === 'string') || !Number.isFinite(Number(receipt[5]))) return null;
    let tests = receipt[7] ?? null;
    if (tests?.startsWith('`')) {
      if (Buffer.byteLength(tests) > 8192) return null;
      tests = JSON.parse(decodeURIComponent(tests.slice(1, -1)));
      if (outcomeSummaryProblem(tests, 4)) return null;
    }
    return { label: receipt[1], command, outcome: receipt[3], completed: receipt[4], tests, head: receipt[8], tree: receipt[9], diff: receipt[10] };
  } catch {
    return null;
  }
}

function receiptChecks(text, state, allowDirty, cwd) {
  if (!text.endsWith('\n')) return { lint: false, scripts: false };
  let lint = false;
  let scripts = false;
  for (const line of text.split('\n')) {
    if (!line.startsWith('- ') || !line.includes(' | ')) continue;
    const receipt = parseReceipt(line);
    if (!receipt) {
      lint = scripts = false;
      continue;
    }
    const argv = JSON.stringify(receipt.command);
    const isLint = argv === '["npm","run","lint"]';
    let isScripts = argv === '["node","--test","--test-concurrency=2","scripts/lib/*.test.mjs"]';
    if (argv === '["npm","run","test:scripts"]') {
      try {
        isScripts = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))?.scripts?.['test:scripts'] ===
          'node --test --test-concurrency=2 "scripts/lib/*.test.mjs"';
      } catch {
        isScripts = false;
      }
    }
    const applicable = receipt.outcome === 'exit 0' && receipt.head === state.head &&
      (state.status === '' ? receipt.tree === 'clean' && receipt.diff === 'none' :
        allowDirty && receipt.tree === 'dirty' && receipt.diff === state.diff);
    if (isLint) lint = applicable;
    if (isScripts) scripts = applicable;
  }
  return { lint, scripts };
}

export function reusableLocalChecks({ allowDirty = false, cwd = process.cwd(), env = process.env, spawnSync: spawn = spawnSync } = {}) {
  const run = (file, args, options) => spawn(file, args, { cwd, env, ...options });
  const before = snapshot(run, env);
  let checks = { lint: false, scripts: false };
  try {
    checks = receiptChecks(readFileSync(worklogLocation(run, cwd).logFile, 'utf8'), before, allowDirty, cwd);
  } catch {
    // Missing or unreadable evidence retains the hook's real verification fallback.
  }
  const after = snapshot(run, env);
  if (!before.head || before.head !== after.head || before.diff === null || before.diff !== after.diff) {
    return { head: null, lint: false, scripts: false };
  }
  return { head: before.head, ...checks };
}

// The argv actually spawned: on Windows bare npm/npx run npm's CLI as the first npm.cmd/npx.cmd on PATH does,
// preferring the one under the global prefix the last line of its npm-prefix.js names, else the one beside it;
// anything else, or no CLI in either place, is spawned unchanged.
function spawnArgv(argv, { run, env, platform }) {
  const tool = argv[0].toLowerCase();
  if (platform !== 'win32' || (tool !== 'npm' && tool !== 'npx')) return argv;
  const cliPath = (base) => join(base, 'node_modules', 'npm', 'bin', `${tool}-cli.js`);
  for (const entry of (env.PATH ?? '').split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!dir || !existsSync(join(dir, `${tool}.cmd`))) continue;
    const prefixJs = join(dir, 'node_modules', 'npm', 'bin', 'npm-prefix.js');
    if (existsSync(prefixJs)) {
      const prefix = run(process.execPath, [prefixJs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const line = prefix.error ? undefined : prefix.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1);
      if (line && existsSync(cliPath(line))) return [process.execPath, cliPath(line), ...argv.slice(1)];
    }
    return existsSync(cliPath(dir)) ? [process.execPath, cliPath(dir), ...argv.slice(1)] : argv;
  }
  return argv;
}

export function escapeReceiptField(value) {
  return JSON.stringify(value).replace(/[`|<>&\u007f-\u009f\u2028\u2029]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// The command's environment: a copy of `env` whose temporary-folder variables, in any letter case, name `folder`.
// In strict mode without an explicit NODE_COMPILE_CACHE the compile cache is off, since a cache inside the run folder
// would fail the run; otherwise the command's own compile cache setting is left as it is.
function runFolderEnv(env, folder, strict) {
  const kept = Object.entries(env).filter(([key]) => !['TMPDIR', 'TMP', 'TEMP'].includes(key.toUpperCase()));
  const cacheOff = strict && !env.NODE_COMPILE_CACHE ? { NODE_DISABLE_COMPILE_CACHE: '1' } : {};
  return { ...Object.fromEntries(kept), ...cacheOff, TMPDIR: folder, TMP: folder, TEMP: folder };
}

const LEFTOVERS_SHOWN = 20;

// Stops the processes still carrying `folder`, then removes it. Returns the receipt state and, when anything was
// left or kept, what to name. `owned`, the verified outcome report, is not a leftover while it is still that
// single-link regular file.
function clearRunFolder(folder, platform, owned) {
  const scan = () => processesUsing(folder, { platform });
  const carriers = scan();
  const unchecked = carriers === 'unchecked';
  const { stopped, survivors } = unchecked || !carriers.length ? { stopped: [], survivors: [] } : stopProcesses(carriers, { processesUsing: scan });
  let names = [];
  try {
    names = readdirSync(folder).filter((name) => name !== owned?.name || !sameFile(lstatSync(join(folder, name)), owned));
    if (survivors.length) return { state: 'failed-RUNNING', names, survivors };
    rmSync(folder, { recursive: true, force: true });
  } catch (error) {
    return { state: `failed-${/** @type {NodeJS.ErrnoException} */ (error)?.code ?? 'UNKNOWN'}`, names, survivors };
  }
  const state = `${names.length ? `cleared-${names.length}` : 'empty'}${stopped.length ? `-stopped-${stopped.length}` : ''}${unchecked ? '-unchecked' : ''}`;
  return { state, names, survivors };
}

// Whether a `node --test` command already chooses its own reporter or runs its tests in this process (isolation
// `none`), by a whole command argument or whole NODE_OPTIONS token, with `_` read as `-`. NODE_OPTIONS is split as Node
// does: only a literal space outside double quotes ends a token, a double quote opens or closes a quoted span and is
// dropped, inside quotes a backslash makes the next character literal, and a token begins only when a character is
// appended, so an empty quoted pair adds none.
function splitNodeOptions(nodeOptions) {
  const tokens = [];
  let token = '';
  let quoted = false;
  for (let index = 0; index < nodeOptions.length; index++) {
    const character = nodeOptions[index];
    if (quoted && character === '\\' && index + 1 < nodeOptions.length) {
      token += nodeOptions[++index];
    } else if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && character === ' ') {
      if (token) tokens.push(token);
      token = '';
    } else {
      token += character;
    }
  }
  if (token) tokens.push(token);
  return tokens;
}

function choosesOwnReporting(command, nodeOptions) {
  return [command, splitNodeOptions(nodeOptions)].some((words) => {
    const tokens = words.map((word) => word.replaceAll('_', '-'));
    return tokens.some((token, index) => token.startsWith('--test-reporter') ||
      ['--test-isolation=none', '--experimental-test-isolation=none'].includes(token) ||
      (['--test-isolation', '--experimental-test-isolation'].includes(token) && tokens[index + 1] === 'none'));
  });
}

// Everything before the command starts: arguments, receipt location, the snapshot before, the run folder and the
// command's environment. Returns `{ finished }`, the result to end with, for a refused invocation or one whose Git
// call an interrupt ended (its run folder then removed), else the state `launch` needs. `env` defaults to process.env
// itself, never a copy: a copy loses Windows' case-insensitive Path. Only the command gets a copy, to point its
// temporary-folder variables at the run folder.
function prepare(args = process.argv.slice(2), dependencies = {}) {
  const {
    spawnSync: spawn = spawnSync,
    env = process.env,
    cwd = process.cwd(),
    platform = process.platform,
    now = () => new Date(),
    hrtime = () => process.hrtime.bigint(),
    output = console,
  } = dependencies;
  const run = (file, fileArgs, options) => spawn(file, fileArgs, { cwd, env, ...options });
  // Preparation's own calls record the first interrupt that ends a Git call. Once one is recorded, later calls spawn
  // nothing and return a failed call's result with empty output, so preparation reaches its interrupt check.
  let interrupt;
  const prepRun = (file, fileArgs, options) => {
    if (interrupt) return { status: null, signal: interrupt, stdout: '' };
    const result = run(file, fileArgs, options);
    if (file === 'git' && (result.signal === 'SIGINT' || result.signal === 'SIGHUP')) interrupt = result.signal;
    return result;
  };

  const separator = args.indexOf('--');
  if (separator < 1 || separator === args.length - 1 || args[separator + 1] === '') {
    output.error('usage: node scripts/run-log.mjs <label words> -- <command> [args...]');
    return { finished: { exitCode: 2 } };
  }
  const label = args.slice(0, separator).join(' ');
  // eslint-disable-next-line no-control-regex -- receipt labels must reject every control character.
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(label)) {
    output.error('run-log: label must not contain control characters or line separators');
    return { finished: { exitCode: 2 } };
  }
  const command = args.slice(separator + 1);
  const rerunReason = env.RUN_LOG_RERUN_REASON ?? null;
  if (rerunReason !== null && !rerunReason.trim()) {
    output.error('run-log: RUN_LOG_RERUN_REASON must be nonblank when supplied');
    return { finished: { exitCode: 2 } };
  }
  const tempMode = env.RUN_LOG_TEMP;
  if (tempMode !== undefined && tempMode !== 'strict') {
    output.error('run-log: RUN_LOG_TEMP must be strict when supplied');
    return { finished: { exitCode: 2 } };
  }

  const { logFile, root } = worklogLocation(prepRun, cwd);
  let scope = 'unknown';
  try {
    if (root && realpathSync.native(cwd) === realpathSync.native(root)) scope = 'root';
  } catch {
    // An unreadable physical path cannot establish repository-root execution.
  }

  const [file, ...fileArgs] = spawnArgv(command, { run: prepRun, env, platform });
  const before = snapshot(prepRun, env);
  let identity = root || cwd;
  try {
    identity = realpathSync.native(identity);
  } catch {
    // An unresolvable path still names its run folders consistently by its own spelling.
  }
  let folder;
  let unavailable;
  try {
    folder = mkdtempSync(join(tmpdir(), runFolderPrefix(identity)));
  } catch (error) {
    unavailable = `unavailable-${/** @type {NodeJS.ErrnoException} */ (error)?.code ?? 'UNKNOWN'}`;
  }
  if (interrupt) {
    abandon({ folder });
    return { finished: { exitCode: 128 + constants.signals[interrupt], signal: interrupt } };
  }
  const commandEnv = folder ? runFolderEnv(env, folder, tempMode === 'strict') : env;
  let reportFolder;
  const nodeName = platform === 'win32' ? /^node(\.exe)?$/i.test(win32.basename(command[0])) : basename(command[0]) === 'node';
  if (folder && (nodeName || command[0] === process.execPath) && command[1] === '--test' &&
      !choosesOwnReporting(command, env.NODE_OPTIONS ?? '')) {
    const { dev, ino } = lstatSync(folder);
    reportFolder = { path: folder, dev, ino };
    fileArgs.unshift('--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${import.meta.url}?report=${encodeURIComponent(join(folder, REPORT_NAME))}`,
      '--test-reporter-destination=stdout');
  }
  return { run, env, cwd, platform, now, hrtime, output, label, command, rerunReason, tempMode, logFile, scope, file, fileArgs, before, folder, reportFolder, unavailable, commandEnv };
}

// Removes the run folder `prepare` made, if any; writes nothing.
function abandon({ folder }) {
  if (folder) rmSync(folder, { recursive: true, force: true });
}

const sameFile = (stats, { dev, ino }) => stats.isFile() && stats.nlink === 1 && stats.dev === dev && stats.ino === ino;

// The outcome report in the run folder `prepare` recorded: `{ owned, content }` when the folder is still that real
// directory and the report a single-link regular file within MAX_REPORT_BYTES, opened as the entry checked, else
// `{ cause }`. Built-ins only: run-log's local import closure is pinned by the toolkit copy list and its fixtures.
function readReport({ path: folder, dev, ino }) {
  const sameFolder = () => {
    const stats = lstatSync(folder);
    return stats.isDirectory() && stats.dev === dev && stats.ino === ino;
  };
  const report = join(folder, REPORT_NAME);
  try {
    if (!sameFolder()) return { cause: 'the run folder was replaced' };
    const named = lstatSync(report);
    if (!named.isFile() || named.nlink !== 1) return { cause: 'the report is not a single-link regular file' };
    if (named.size > MAX_REPORT_BYTES) return { cause: `the report is over ${MAX_REPORT_BYTES} bytes` };
    const fd = openSync(report, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
    let content;
    try {
      const opened = fstatSync(fd);
      if (!sameFile(opened, named) || opened.size > MAX_REPORT_BYTES) return { cause: 'the report changed as it was opened' };
      const buffer = Buffer.alloc(opened.size + 1);
      const length = readSync(fd, buffer, 0, buffer.length, 0);
      if (length !== opened.size) return { cause: 'the report changed as it was read' };
      content = buffer.toString('utf8', 0, length);
    } finally {
      closeSync(fd);
    }
    if (!sameFolder()) return { cause: 'the run folder was replaced' };
    return { owned: { name: REPORT_NAME, dev: named.dev, ino: named.ino }, content };
  } catch (error) {
    return { cause: `the report could not be read (${/** @type {NodeJS.ErrnoException} */ (error)?.code ?? /** @type {Error} */ (error)?.message})` };
  }
}

// Percent-encoded JSON with `" , : [ ]` kept readable: no backslash, whitespace or brace to scan or decode on paste.
const encodeTestsField = (summary) => encodeURIComponent(JSON.stringify(summary)).replace(/%(22|2C|3A|5B|5D)/g, (sequence) => decodeURIComponent(sequence));

// The `tests=` value and the reasons to write for a read report, or `{ cause }` when the outcomes stay unread.
function recordedOutcomes(read, result, cwd) {
  if (result.error || result.status === null) return { cause: 'the command ended without an exit code' };
  if (read.cause) return read;
  let summary;
  try {
    summary = JSON.parse(read.content);
  } catch {
    return { cause: 'the report is not JSON' };
  }
  if (summary?.broken === true) return { cause: 'the reporter could not summarise the run' };
  const problem = outcomeSummaryProblem(summary, 6);
  if (problem) return { cause: problem };
  const written = (file) => relative(cwd, resolve(cwd, file)).split(sep).join('/');
  const notPassed = summary.notPassed.map(([file, name, nesting, outcome]) => [written(file), outcome === 'unloaded' ? written(file) : name, nesting, outcome]);
  const field = `\`${encodeTestsField({ ...Object.fromEntries(OUTCOME_COUNTS.map((key) => [key, summary[key]])), notPassed })}\``;
  if (Buffer.byteLength(field) > 8192) return { cause: 'the recorded outcomes are over 8192 bytes' };
  return { field, reasons: notPassed.length ? summary.notPassed.map((row) => row.slice(4)) : null };
}

// Appends `text` to the log, writing every byte, only into a single-link regular log inside the checkout's own real worklog
// folder, each checked before and after the open; throws otherwise, an error after any byte was written marked `partial`.
function appendContained(logFile, text) {
  const worklog = dirname(logFile);
  const claude = dirname(worklog);
  const realDirectory = (path) => {
    const stats = lstatSync(path);
    if (!stats.isDirectory()) throw new Error(`${path} is not a real directory`);
    return stats;
  };
  realDirectory(claude);
  const folder = realDirectory(worklog);
  if (realpathSync(worklog) !== join(realpathSync(dirname(claude)), '.claude', 'worklog')) throw new Error(`${worklog} is outside the checkout`);
  const named = lstatSync(logFile, { throwIfNoEntry: false });
  if (named && (!named.isFile() || named.nlink !== 1)) throw new Error(`${logFile} is not a single-link regular file`);
  const { O_WRONLY, O_APPEND, O_CREAT, O_EXCL, O_NOFOLLOW } = fsConstants;
  const fd = openSync(logFile, named ? O_WRONLY | O_APPEND | (O_NOFOLLOW ?? 0) : O_WRONLY | O_APPEND | O_CREAT | O_EXCL);
  let written = 0;
  try {
    const opened = fstatSync(fd);
    if (!sameFile(opened, named ?? opened) || !sameFile(lstatSync(logFile), opened)) throw new Error(`${logFile} changed as it was opened`);
    realDirectory(claude);
    const after = realDirectory(worklog);
    if (after.dev !== folder.dev || after.ino !== folder.ino) throw new Error(`${worklog} was replaced`);
    const bytes = Buffer.from(text);
    try {
      while (written < bytes.length) written += writeSync(fd, bytes, written);
    } catch (error) {
      if (written) /** @type {Error & { partial?: boolean }} */ (error).partial = true;
      throw error;
    }
  } catch (error) {
    try { closeSync(fd); } catch { /* the error already thrown stands */ }
    throw error;
  }
  try {
    closeSync(fd);
  } catch (error) {
    if (written) /** @type {Error & { partial?: boolean }} */ (error).partial = true;
    throw error;
  }
}

// Runs the command, clears its run folder and appends the receipt; returns `{ exitCode, signal }`.
function launch(prepared) {
  const { run, env, cwd, platform, now, hrtime, output, label, command, rerunReason, tempMode, logFile, scope, file, fileArgs, before, folder, reportFolder, unavailable, commandEnv } = prepared;
  const started = now().toISOString();
  const startedTick = hrtime();
  const result = run(file, fileArgs, { stdio: 'inherit', shell: false, env: commandEnv });
  const elapsedMs = Number(hrtime() - startedTick) / 1e6;
  const completed = now().toISOString();
  const read = reportFolder && readReport(reportFolder);
  const cleared = folder ? clearRunFolder(folder, platform, read?.owned) : { state: /** @type {string} */ (unavailable), names: [], survivors: [] };
  let outcome;
  let exitCode;
  let signal;
  if (result.error) {
    outcome = `spawn failed (${result.error.code ?? result.error.message})`;
    exitCode = 127;
  } else if (result.status === null) {
    outcome = `killed by ${result.signal}`;
    signal = result.signal;
  } else {
    outcome = `exit ${result.status}`;
    exitCode = result.status;
  }
  const kept = /^(failed|unavailable)-/.test(cleared.state);
  if (kept || (tempMode === 'strict' && cleared.state !== 'empty' && cleared.state !== 'empty-unchecked')) {
    const shown = cleared.names.slice(0, LEFTOVERS_SHOWN).join(', ');
    const more = cleared.names.length > LEFTOVERS_SHOWN ? ` and ${cleared.names.length - LEFTOVERS_SHOWN} more` : '';
    output.error(`run-log: temporary folder ${folder ?? '(none)'} ${cleared.state}${shown ? `; left: ${shown}${more}` : ''}${cleared.survivors.length ? `; still running: ${cleared.survivors.join(', ')}` : ''}`);
    // The receipt records the failure run-log returns, so a hook never reuses it as a pass.
    if (exitCode === 0) {
      exitCode = 1;
      outcome = 'exit 1';
    }
  }
  const outcomes = read ? recordedOutcomes(read, result, cwd) : {};
  if (outcomes.cause) output.error(`run-log: test outcomes unread: ${outcomes.cause}`);
  const state = renderState(before, snapshot(run, env));
  const recordedCommand = escapeReceiptField(command);
  const recordedReason = escapeReceiptField(rerunReason);
  const line = `- ${started} | ${label} | \`${recordedCommand}\` | ${outcome} | completed=${completed} | elapsedMs=${elapsedMs} | rerunReason=\`${recordedReason}\` | temp=${cleared.state} | tests=${outcomes.field ?? 'unread'} | scope=${scope} | ${state}`;
  try {
    mkdirSync(dirname(logFile), { recursive: true });
    if (outcomes.reasons) {
      try {
        const gitEnv = Object.fromEntries(Object.entries(commandEnv).filter(([key]) => key.toUpperCase() !== 'GIT_INDEX_FILE'));
        if (run('git', ['check-ignore', '--', logFile], { encoding: 'utf8', env: gitEnv })?.status !== 0) throw new Error('the log is not a Git-ignored file');
        appendContained(logFile, `${line}\n  reasons: \`${escapeReceiptField(outcomes.reasons)}\`\n`);
      } catch (refusal) {
        if (/** @type {{ partial?: boolean }} */ (refusal)?.partial) throw refusal;
        output.error(`run-log: reasons line not written (${/** @type {NodeJS.ErrnoException} */ (refusal)?.code ?? /** @type {Error} */ (refusal)?.message})`);
        appendFileSync(logFile, `${line}\n`);
      }
    } else appendFileSync(logFile, `${line}\n`);
    output.log(line);
  } catch (error) {
    output.error(`run-log: could not write receipt (${/** @type {NodeJS.ErrnoException} */ (error)?.code ?? /** @type {NodeJS.ErrnoException} */ (error)?.message ?? error})`);
    if (exitCode === 0) exitCode = 1;
  }
  return { exitCode, signal };
}

export function main(args = process.argv.slice(2), dependencies = {}) {
  const prepared = prepare(args, dependencies);
  return prepared.finished ?? launch(prepared);
}

// Both sides through realpath: Node loads a symlinked entry by its real path, and a mismatch would exit 0 with no receipt. An entry that is not a file, such as standard input, is never this module.
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  // Recorders stay registered from before preparation until after the receipt, so an interrupt never ends the logger
  // mid-preparation or before the receipt, and the fingerprint's scratch folder is always removed. An interrupt that
  // ends a Git call of preparation finishes the run there, with that signal. Preparation is synchronous, so one
  // event-loop turn after it delivers a signal that reached the logger meanwhile: the logger then abandons the run.
  // spawnSync cannot forward a signal sent to the logger alone, so one arriving after that turn lets the command run to
  // its end; the logger clears its folder, writes its receipt, then ends by that signal, which a further turn delivers.
  let received;
  const record = (name) => {
    received ??= name;
  };
  process.on('SIGINT', record);
  process.on('SIGHUP', record);
  const prepared = prepare();
  await new Promise((resolve) => setImmediate(resolve));
  let exitCode;
  let resultSignal;
  if (prepared.finished) ({ exitCode, signal: resultSignal } = prepared.finished);
  else if (received) abandon(prepared);
  else {
    ({ exitCode, signal: resultSignal } = launch(prepared));
    await new Promise((resolve) => setImmediate(resolve));
  }
  process.off('SIGINT', record);
  process.off('SIGHUP', record);
  const signal = resultSignal ?? received;
  if (signal) {
    process.kill(process.pid, signal);
    process.exit(128 + constants.signals[signal]);
  }
  process.exit(exitCode);
}
