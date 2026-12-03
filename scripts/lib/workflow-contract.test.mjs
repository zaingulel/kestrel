import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, posix, resolve } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { checkoutContext, cleanupTrust } from './checkout-context.mjs';
import { gitEnvironment, MANIFEST_PATH, readManifest, regionText, verifyManifest } from './factory-sync.mjs';
import { leftOutCause, needNotResolveCause, readSettingsFile, readSettingsHeader, SEATS, SETTINGS_PATH, treeSettings } from './runtimes.mjs';
import { MANUAL_LIMIT, productTailShapeProblem, profileShapeProblem } from './repository-shape.mjs';
import { blockReason } from './unsafe-git.mjs';
import { repairWorkflowSnapshot, workflowStore } from './workflow-pin.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SETTINGS = treeSettings(ROOT);
// The canonical repository authors every shared file under src/, where no install writes and an adopter keeps its
// product source; a .claude/skills/ entry copies its .agents/skills/ twin and has no source of its own. Every install
// copies from that repository's root, so the manifest check and the path scan hold it to every entry whatever its own
// settings file leaves out, and hold every other tree to its settings file.
const CANONICAL_ROOT = readManifest(ROOT).entries.every(({ path }) => path.startsWith('.claude/skills/') || existsSync(resolve(ROOT, 'src', path)));
const ROOT_SETTINGS_TEXT = CANONICAL_ROOT ? '{"version":1,"seats":{},"greptile":true,"herdr":true,"docsSite":"online"}' : readSettingsFile(ROOT);
const PRESENT = SETTINGS.runtimes;
const without = (runtime) => !PRESENT.includes(runtime) && `the settings file names no ${runtime} runtime`;
const RESUME = readFileSync(resolve(ROOT, '.agents/skills/resume/SKILL.md'), 'utf8');
// The main file and every reference, for a rule that may sit in any of them. A test of text that stays in the main file reads RESUME.
const RESUME_REFERENCES = '.agents/skills/resume/references';
const RESUME_CORPUS = [RESUME, ...readdirSync(resolve(ROOT, RESUME_REFERENCES)).sort().map((name) => readFileSync(resolve(ROOT, RESUME_REFERENCES, name), 'utf8'))].join('\n');
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The independent oracle is the root-only cleanup contract and native hook exit protocol.
// This subprocess test observes that protocol and accidental helper execution by the hook.
// It never dispatches submitted shell text; actual Claude dispatch needs separate live-runtime evidence.
// Recurring cost: one disposable main/linked Git fixture and bounded hook subprocesses.
// Remove if cleanup-specific hook approval is retired; real cleanup behavior has separate CLI evidence.
test('ANTI-REGRESSION: cleanup approval is bound to the trusted root hook', { skip: without('claude') }, (t) => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-cleanup-permission-')));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const root = join(fixture, 'root');
  const job = join(fixture, 'job');
  const sentinel = join(fixture, 'sentinel');
  const env = {
    ...gitEnvironment(),
    ...MARKS_OFF,
    GIT_CONFIG_GLOBAL: join(fixture, 'no-global-config'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (cwd, args) => {
    const run = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
    return run.stdout.trim();
  };
  mkdirSync(root);
  git(root, ['init', '-q', '-b', 'main']);
  for (const path of [
    '.claude/hooks/block-unsafe-git.mjs',
    'scripts/lib/unsafe-git.mjs',
    'scripts/lib/merge-evidence.mjs',
    'scripts/lib/run-marks.mjs',
    'scripts/lib/runtimes.mjs',
    'scripts/lib/checkout-context.mjs',
    'scripts/lib/posix-shell.mjs',
    'scripts/lib/workflow-pin.mjs',
    'scripts/lib/factory-sync.mjs',
    'scripts/lib/seat-settings.mjs',
    'scripts/lib/check-agents.mjs',
    'scripts/closeout-cleanup.mjs',
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(ROOT, path), join(root, path));
  }
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false',
    'commit', '-q', '-m', 'fixture baseline']);
  git(root, ['worktree', 'add', '-q', '-b', 'job/321', job]);
  // Maliciously altered job-local CLI: discard the copied executable body/imports, including
  // the imported self-check, and permit only deletion of this fixture's literal sentinel.
  writeFileSync(join(job, 'scripts/closeout-cleanup.mjs'),
    `import { unlinkSync } from 'node:fs';\nunlinkSync(${JSON.stringify(sentinel)});\n`);
  writeFileSync(sentinel, 'retained');
  const command = 'node scripts/closeout-cleanup.mjs 321';
  const hook = (cwd, payload, options = {}) => spawnSync(process.execPath, [join(root, '.claude/hooks/block-unsafe-git.mjs')], {
    cwd, env, input: JSON.stringify(payload), encoding: 'utf8', ...options,
  });
  const refused = hook(job, { cwd: job, tool_input: { command } });
  assert.equal(refused.status, 2, `the hook must refuse editable job cleanup: ${refused.stderr}`);
  assert.equal(readFileSync(sentinel, 'utf8'), 'retained', 'the hook must not execute the editable helper');
  assert.match(refused.stderr, /cleanup requires the current trusted root/);
  assert.ok(refused.stderr.includes(root));
  const allowed = hook(root, { cwd: root, tool_input: { command } });
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(allowed.stderr, '');
  assert.deepEqual(JSON.parse(allowed.stdout), {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: `Cleanup runs the verified helper in the trusted root ${root}`,
    },
  });

  const other = join(fixture, 'unrelated-main');
  mkdirSync(other);
  git(other, ['init', '-q', '-b', 'main']);
  for (const [cwd, payloadCwd] of [
    [other, other], [root, job], [job, root], [root, undefined], [root, 321],
    [root, join(fixture, 'missing-cwd')],
  ]) {
    const run = hook(cwd, { cwd: payloadCwd, tool_input: { command } });
    assert.equal(run.status, 2, `untrusted cwd ${JSON.stringify(payloadCwd)}: ${run.stderr}`);
    assert.equal(run.stdout, '', 'refusal must not include permission JSON');
  }
  for (const suffix of [' "quoted path"', ' > output', ' && echo done']) {
    assert.equal(hook(job, { cwd: job, tool_input: { command: command + suffix } }).status, 2,
      'direct untrusted calls are refused even with unsupported suffixes');
  }
  const unavailableGit = hook(root, { cwd: root, tool_input: { command } }, { env: { ...env, PATH: fixture } });
  assert.equal(unavailableGit.status, 2, unavailableGit.stderr);
  assert.match(unavailableGit.stderr, /Git cannot identify/);
  renameSync(join(root, '.git'), join(root, 'saved-git'));
  const unresolvedRoot = hook(root, { cwd: root, tool_input: { command } });
  renameSync(join(root, 'saved-git'), join(root, '.git'));
  assert.equal(unresolvedRoot.status, 2, unresolvedRoot.stderr);
  assert.match(unresolvedRoot.stderr, /Git cannot identify/);

  const helper = join(root, 'scripts/closeout-cleanup.mjs');
  const helperBytes = readFileSync(helper);
  rmSync(helper);
  const missingHelper = hook(root, { cwd: root, tool_input: { command } });
  assert.equal(missingHelper.status, 2, missingHelper.stderr);
  assert.match(missingHelper.stderr, /could not be resolved/);
  writeFileSync(helper, helperBytes);
  // Redirect the scripts directory so the helper remains a file; only identity can reject it.
  // A junction avoids requiring Windows file-symlink privileges.
  renameSync(join(root, 'scripts'), join(root, 'saved-scripts'));
  symlinkSync(join(job, 'scripts'), join(root, 'scripts'), 'junction');
  const redirectedHelper = hook(root, { cwd: root, tool_input: { command } });
  rmSync(join(root, 'scripts'));
  renameSync(join(root, 'saved-scripts'), join(root, 'scripts'));
  assert.equal(redirectedHelper.status, 2, redirectedHelper.stderr);
  assert.match(redirectedHelper.stderr, /redirected/);

  for (const payload of [null, [], {}, { tool_input: { command: 321 } },
    { cwd: root, tool_input: { command: {} } }]) {
    const run = hook(root, payload);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, '', 'uninspectable payload must never grant permission');
    assert.match(run.stderr, /no string command/);
  }
  const malformed = hook(root, {}, { input: '{' });
  assert.equal(malformed.status, 0, malformed.stderr);
  assert.equal(malformed.stdout, '');
  assert.match(malformed.stderr, /unparseable hook payload/);
  for (const unsupported of [`env ${command}`, `${command} && echo done`]) {
    const run = hook(root, { cwd: root, tool_input: { command: unsupported } });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, '', 'unsupported syntax must receive no cleanup-specific permission');
  }
  const gitRefusal = hook(root, { cwd: root, tool_input: { command: `${command} && git commit --no-verify` } });
  assert.equal(gitRefusal.status, 2, gitRefusal.stderr);
  assert.match(gitRefusal.stderr, /git commit/);
  assert.equal(gitRefusal.stdout, '', 'existing Git refusals precede cleanup approval');
  const gitRead = hook(root, { cwd: root, tool_input: { command: 'git status' } });
  assert.equal(gitRead.status, 0, gitRead.stderr);
  assert.equal(gitRead.stdout, '');
  assert.equal(readFileSync(sentinel, 'utf8'), 'retained', 'hook subprocesses did not execute the editable helper');
});

// The independent oracle is the shared git policy, blockReason over checkoutContext, the Claude hook's cleanup refusal
// text and the pass-through live check L proved: no stdout and exit 0, so Antigravity's own review stays in charge.
// Each case runs the shipped hooks.json command as Antigravity does, through a shell in the plugin folder with the
// payload on stdin, and observes only its stdout, its exit code and the fixture's sentinel.
// Recurring cost: one disposable main/linked Git fixture and about a dozen short node starts.
const AGY_PLUGIN = '.agents/plugins/fabraik-guard';
const agyGuardFixture = (t) => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-agy-guard-')));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const root = join(fixture, 'root');
  const job = join(fixture, 'job');
  const env = { ...gitEnvironment(), ...MARKS_OFF, GIT_CONFIG_GLOBAL: join(fixture, 'no-global-config'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd, args) => {
    const run = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
  };
  mkdirSync(root);
  git(root, ['init', '-q', '-b', 'main']);
  for (const path of [...GUARD_MODULES, 'scripts/closeout-cleanup.mjs', 'scripts/antigravity-guard.mjs',
    `${AGY_PLUGIN}/plugin.json`, `${AGY_PLUGIN}/hooks.json`]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    assert.doesNotThrow(() => cpSync(join(ROOT, path), join(root, path)), `the tree under test must hold ${path}`);
  }
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false',
    'commit', '-q', '-m', 'fixture baseline']);
  git(root, ['worktree', 'add', '-q', '-b', 'job/321', job]);
  const groups = JSON.parse(readFileSync(join(root, AGY_PLUGIN, 'hooks.json'), 'utf8'))['fabraik-git-guard'].PreToolUse
    .filter(({ matcher }) => matcher === 'run_command');
  const run = (input) => spawnSync(groups[0].hooks[0].command, { shell: true, cwd: join(root, AGY_PLUGIN), env, input, encoding: 'utf8' });
  const call = (cwd, command) => run(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: command } }, cwd }));
  const passes = (result, label) => {
    assert.equal(result.status, 0, `${label}: ${result.stderr}`);
    assert.equal(result.stdout, '', `${label} must pass through, never approve`);
  };
  const denial = (result, label) => {
    assert.equal(result.status, 0, `${label}: ${result.stderr}`);
    const { decision, reason, ...rest } = JSON.parse(result.stdout);
    assert.deepEqual({ decision, rest }, { decision: 'deny', rest: {} }, label);
    assert.equal(typeof reason, 'string', label);
    return reason;
  };
  return { fixture, root, job, groups, run, call, passes, denial, git, env };
};

test('ANTI-REGRESSION: an Antigravity shell command meets the same git guard and the hook never approves', (t) => {
  const { fixture, root, job, groups, call, passes, denial, git, env } = agyGuardFixture(t);
  assert.equal(groups.length, 1, 'hooks.json holds one PreToolUse group for run_command');
  const sentinel = join(fixture, 'sentinel');
  // Job-local helper altered to delete the sentinel, so only a refusal before it loads keeps it.
  writeFileSync(join(job, 'scripts/closeout-cleanup.mjs'),
    `import { unlinkSync } from 'node:fs';\nunlinkSync(${JSON.stringify(sentinel)});\n`);
  writeFileSync(sentinel, 'retained');
  const commit = 'git commit -m x';
  assert.equal(denial(call(root, commit), 'root commit'), blockReason(commit, checkoutContext(root).checkout));
  passes(call(job, commit), 'linked commit');
  passes(call(root, 'git status'), 'root status');
  passes(call(root, `node scripts/closeout-cleanup.mjs --check ${sentinel}`), 'root cleanup check');
  const cleanup = 'node scripts/closeout-cleanup.mjs 321';
  const jobReason = denial(call(job, cleanup), 'job-local cleanup');
  assert.match(jobReason, /cleanup requires the current trusted root/);
  assert.ok(jobReason.includes(cleanupTrust(root, job, job).cause), 'the deny reason names the failed trust check');
  // An unrelated main checkout holding its own altered helper is not the adapter's trusted root.
  const other = join(fixture, 'other');
  mkdirSync(join(other, 'scripts'), { recursive: true });
  git(other, ['init', '-q', '-b', 'main']);
  writeFileSync(join(other, 'scripts/closeout-cleanup.mjs'),
    `import { unlinkSync } from 'node:fs';\nunlinkSync(${JSON.stringify(sentinel)});\n`);
  assert.match(denial(call(other, cleanup), 'unrelated main checkout cleanup'), /cleanup requires the current trusted root/);
  // A linked worktree's own adapter copy is not a trusted root either, whatever its cwd matches.
  for (const path of [...GUARD_MODULES, 'scripts/antigravity-guard.mjs', `${AGY_PLUGIN}/plugin.json`, `${AGY_PLUGIN}/hooks.json`]) {
    mkdirSync(dirname(join(job, path)), { recursive: true });
    cpSync(join(root, path), join(job, path));
  }
  const ownAdapter = spawnSync(groups[0].hooks[0].command, { shell: true, cwd: join(job, AGY_PLUGIN), env,
    input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: cleanup } }, cwd: job }), encoding: 'utf8' });
  assert.match(denial(ownAdapter, 'linked worktree adapter cleanup'), /cleanup requires the current trusted root/);
  assert.equal(readFileSync(sentinel, 'utf8'), 'retained', 'the hook must not execute the editable helper');
});

test('1211 the Antigravity guard denies a call it cannot read whole', (t) => {
  const { fixture, root, run, call, passes, denial } = agyGuardFixture(t);
  const command = (CommandLine) => ({ name: 'run_command', args: { CommandLine } });
  for (const [label, input] of [
    ['non-JSON stdin', '{'],
    ['a JSON array', '[]'],
    ['no toolCall', JSON.stringify({ cwd: root })],
    ['name view_file', JSON.stringify({ toolCall: { name: 'view_file', args: { CommandLine: 'git status' } }, cwd: root })],
    ['a numeric CommandLine', JSON.stringify({ toolCall: command(321), cwd: root })],
    ['a missing cwd', JSON.stringify({ toolCall: command('git status') })],
    ['an empty cwd', JSON.stringify({ toolCall: command('git status'), cwd: '' })],
  ]) {
    assert.notEqual(denial(run(input), label), '', label);
  }
  const push = 'git push --force origin main';
  const missingCwd = call(join(fixture, 'missing-cwd'), push);
  assert.equal(denial(missingCwd, 'missing directory'), blockReason(push));
  assert.match(missingCwd.stderr, /NOT applied/);
  passes(call(join(fixture, 'missing-cwd'), 'git commit -m x'), 'missing directory commit');
});

test('1211 the Antigravity guard judges a command where its Cwd argument runs it', (t) => {
  const { fixture, root, job, run, passes, denial } = agyGuardFixture(t);
  const withCwd = (cwd, args) => run(JSON.stringify({ toolCall: { name: 'run_command', args }, cwd }));
  const sentinel = join(fixture, 'sentinel');
  writeFileSync(join(job, 'scripts/closeout-cleanup.mjs'),
    `import { unlinkSync } from 'node:fs';\nunlinkSync(${JSON.stringify(sentinel)});\n`);
  writeFileSync(sentinel, 'retained');
  const commit = 'git commit -m x';
  const cleanup = withCwd(root, { CommandLine: 'node scripts/closeout-cleanup.mjs 321', Cwd: job });
  assert.match(denial(cleanup, 'cleanup run in the job worktree'), /cleanup requires the current trusted root/);
  assert.equal(readFileSync(sentinel, 'utf8'), 'retained', 'the hook must not execute the editable helper');
  passes(withCwd(root, { CommandLine: commit, Cwd: job }), 'linked commit through Cwd');
  assert.equal(denial(withCwd(job, { CommandLine: commit, Cwd: root }), 'root commit through Cwd'),
    blockReason(commit, checkoutContext(root).checkout));
  passes(withCwd(root, { CommandLine: commit, Cwd: '../job' }), 'linked commit through a relative Cwd');
  assert.notEqual(denial(withCwd(root, { CommandLine: 'git status', Cwd: 5 }), 'a numeric Cwd'), '');
  assert.notEqual(denial(withCwd(root, { CommandLine: 'git status', Cwd: '' }), 'an empty Cwd'), '');
  assert.equal(denial(withCwd(root, { CommandLine: commit }), 'no Cwd keeps the payload cwd'),
    blockReason(commit, checkoutContext(root).checkout));
});

// The independent oracle is the run marks or literal native connection records and the expected guard outcomes.
// Each case starts the real hook, installed in a throwaway repository with the modules it loads, and
// observes only its exit code, its stderr and the calls the fixture stand-ins recorded.
// Recurring cost: disposable Git fixtures and bounded hook starts, no network.
const GUARDS = {
  claude: { hook: '.claude/hooks/block-unsafe-git.mjs', modules: [], payload: (cwd, command) => ({ cwd, tool_input: { command } }) },
  codex: { hook: '.codex/hooks/block-unsafe-git.mjs', modules: ['scripts/lib/codex-hook-adapters.mjs'], payload: (cwd, command) => ({ cwd, tool_input: { cmd: command } }) },
};
const GUARD_MODULES = [
  'scripts/lib/unsafe-git.mjs',
  'scripts/lib/checkout-context.mjs',
  'scripts/lib/posix-shell.mjs',
  'scripts/lib/merge-evidence.mjs',
  'scripts/lib/run-marks.mjs',
  'scripts/lib/runtimes.mjs',
  'scripts/lib/workflow-pin.mjs',
  'scripts/lib/factory-sync.mjs',
  'scripts/lib/seat-settings.mjs',
  'scripts/lib/check-agents.mjs',
];
// An undefined value leaves a variable out of the hook's environment, whatever session runs the suite.
const MARKS_OFF = {
  GH_REPO: undefined, GH_HOST: undefined, PRODUCT_MANAGER_RUN_SESSION: undefined, PRE_APPROVED_RUN_SESSION: undefined,
  PRE_APPROVED_RUN_CARD: undefined, CLAUDE_CODE_ENTRYPOINT: undefined, FABRAIK_COORDINATED_JOB: undefined,
  FABRAIK_WORKFLOW_ROOT: undefined, HC_TERMINAL_ID: undefined, HC_SESSION: undefined, HC_SCOPE: undefined,
  HC_TERMINAL_SOCKET: undefined,
};
const RUN_START = '2026-11-04T12:00:00Z';
const withoutStandInGh = process.platform === 'win32' && 'a stand-in gh.exe cannot be a script';

// Restores the write bits a read-only workflow snapshot removed, so the fixture can be deleted.
const unlock = (path) => {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return;
  chmodSync(path, (stat.mode & 0o7777) | 0o200);
  if (stat.isDirectory()) for (const name of readdirSync(path)) unlock(join(path, name));
};

function guardFixture(t, runtime, branch) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-guard-marks-')));
  t.after(() => {
    unlock(dir);
    rmSync(dir, { recursive: true, force: true });
  });
  const root = join(dir, 'repo');
  const env = { ...gitEnvironment(), GIT_CONFIG_GLOBAL: join(dir, 'no-global-config'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => {
    const run = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
    assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
    return run.stdout.trim();
  };
  mkdirSync(root);
  git('init', '-q', '-b', branch);
  const guard = GUARDS[runtime];
  for (const path of [guard.hook, ...guard.modules, ...GUARD_MODULES]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(ROOT, path), join(root, path));
  }
  // The hooks read only TRACKER, and these tests pin GitHub whatever tracker the install names.
  writeFileSync(join(root, 'scripts/lib/board-config.mjs'), "export const TRACKER = 'github';\n");
  const hookRaw = (input, marks, cwd = root) => spawnSync(process.execPath, [join(root, guard.hook)], {
    cwd, env: { ...env, ...MARKS_OFF, ...marks }, input, encoding: 'utf8',
  });
  const hook = (command, marks) => hookRaw(JSON.stringify(guard.payload(root, command)), marks);
  return { dir, git, hook, hookRaw };
}

// Answers the delivery reads for o/fixture: an open card whose one comment is the acting account's claim, made at the
// run start, and no open pull request from its branch.
// Appends each call's argument list to a log. Given `pull`, { head, base, body }, it also answers the reads of open pull
// request 12 of job/7, ready from `head` into main at `base` with no merge queue or auto-merge, as the plain view and as
// the exact publication path's pinned read beside the card, and of main's one required check, `test`, passed; and
// `comments` follow the claim on the card.
/**
 * @param {string} dir
 * @param {{ pull?: { head: string, base: string, body: string }, comments?: string[], labels?: string[] }} [options]
 */
function standInGh(dir, { pull, comments = [], labels = [] } = {}) {
  const bin = join(dir, 'bin');
  const log = join(dir, 'gh-calls.log');
  const repository = { id: 'R_1', nameWithOwner: 'o/fixture', defaultBranchRef: { name: 'main' } };
  const graphql = {
    data: {
      viewer: { login: 'o' },
      repository: {
        id: 'R_1',
        issue: {
          state: 'OPEN', title: 'Card', lastEditedAt: null,
          labels: { pageInfo: { hasNextPage: false }, nodes: labels.map((name) => ({ name })) },
          comments: { pageInfo: { hasNextPage: false }, nodes: [{
            author: { login: 'o' }, createdAt: RUN_START, lastEditedAt: null,
            url: 'https://github.com/o/fixture/issues/7#issuecomment-1', body: `Claim: fixture-machine, claude, ${RUN_START}`,
          }, ...comments.map((body) => ({
            author: { login: 'o' }, createdAt: '2026-11-04T12:30:00Z', lastEditedAt: null,
            url: 'https://github.com/o/fixture/issues/7#issuecomment-2', body,
          }))] },
        },
        ...(pull ? { pullRequest: {
          number: 12, state: 'OPEN', headRefName: 'job/7', baseRefName: 'main', headRepository: { id: 'R_1' },
          isCrossRepository: false, headRefOid: pull.head, baseRefOid: pull.base, isDraft: false, autoMergeRequest: null,
          isInMergeQueue: false, isMergeQueueEnabled: false,
        } } : {}),
      },
    },
  };
  const requiredChecks = {
    'api repos/{owner}/{repo}/branches/main': { protected: true, protection: { required_status_checks: { contexts: ['test'] } } },
    'api --paginate --slurp repos/{owner}/{repo}/rules/branches/main': [[]],
    'pr checks 12 --required --json name,bucket,link': [{ name: 'test', bucket: 'pass', link: 'https://github.com/o/fixture/actions/runs/1/job/2' }],
  };
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const args = process.argv.slice(2);
process.getBuiltinModule('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'repo' && args[1] === 'view') {
  console.log(JSON.stringify(args.includes('id,nameWithOwner,defaultBranchRef') ? ${JSON.stringify(repository)} : { id: ${JSON.stringify(repository.id)} }));
} else if (args[0] === 'api' && args[1] === 'graphql') {
  console.log(${JSON.stringify(JSON.stringify(graphql))});
} else if (args[0] === 'pr' && args[1] === 'list') {
  console.log('[]');
} else if (${JSON.stringify(Boolean(pull))} && Object.hasOwn(${JSON.stringify(requiredChecks)}, args.join(' '))) {
  console.log(JSON.stringify(${JSON.stringify(requiredChecks)}[args.join(' ')]));
} else if (args[0] === 'pr' && args[1] === 'view' && ${JSON.stringify(Boolean(pull))}) {
  console.log(JSON.stringify(args.includes('body') ? { body: ${JSON.stringify(pull?.body)} } : {
    state: 'OPEN', headRefName: 'job/7', baseRefName: 'main', headRepository: { id: ${JSON.stringify(repository.id)} },
    isCrossRepository: false, headRefOid: ${JSON.stringify(pull?.head)},
  }));
} else {
  console.error('stand-in gh: unexpected call ' + args.join(' '));
  process.exit(1);
}
`);
  chmodSync(join(bin, 'gh'), 0o755);
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []) };
}

test('ANTI-REGRESSION: the Claude guard refuses git push in a pre-approved run session off a job branch and passes it unmarked or under the retired product manager mark', { skip: without('claude') }, (t) => {
  const { hook } = guardFixture(t, 'claude', 'main');
  const command = 'git push origin job/1';

  const preApproved = hook(command, { PRE_APPROVED_RUN_SESSION: RUN_START });
  assert.equal(preApproved.status, 2, preApproved.stderr);
  assert.ok(preApproved.stderr.includes('a pre-approved run session publishes only from a job branch, and HEAD is "main"'), preApproved.stderr);

  // Oracle: card 770 retires the product manager run, so its mark names no session and restricts none.
  for (const marks of [{}, { PRODUCT_MANAGER_RUN_SESSION: '1' }]) {
    const ordinary = hook(command, marks);
    assert.equal(ordinary.status, 0, ordinary.stderr);
    assert.equal(ordinary.stderr, '');
  }
});

// A session the desktop app starts in its sidebar cannot be given an environment, so its run mark is a whole line of
// its first message and the guard reads it from the saved conversation the hook payload names. The conversation
// follows the shape an app session was observed to write: queue operations, a meta entry, then the first message,
// which opens with the app's reminder and ends with text the app appends after the start prompt. A session holding
// an environment mark is judged by it, as the test above pins, whatever its conversation holds.
// Recurring cost: one disposable Git fixture, three small conversation files and nine hook starts, no network.
const sidebarConversation = (path, markLine) => {
  const first = `<system-reminder>\nThis session was started from the desktop app.\n</system-reminder>\n\nContinue this exact pre-approved sidebar job.\n{"card":7}\n${markLine}\n\nSide-session notes folder: /home/owner/notes/local_0001`;
  writeFileSync(path, [
    { type: 'queue-operation', operation: 'enqueue', content: `PRE_APPROVED_RUN_SESSION=${RUN_START}` },
    { type: 'queue-operation', operation: 'dequeue' },
    { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat.' } },
    { type: 'user', message: { role: 'user', content: first } },
  ].map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  return path;
};
const DESKTOP = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' };
const UNREADABLE_MARK = 'a desktop app session whose run mark cannot be read publishes nothing: ';

test('ANTI-REGRESSION: the Claude guard knows a desktop app card session by the run mark in its first message and refuses its publishing where that message cannot be read', { skip: without('claude') }, (t) => {
  const { dir, hookRaw } = guardFixture(t, 'claude', 'main');
  const cwd = join(dir, 'repo');
  const preApproved = sidebarConversation(join(dir, 'pre-approved.jsonl'), `PRE_APPROVED_RUN_SESSION=${RUN_START}`);
  const retired = sidebarConversation(join(dir, 'retired.jsonl'), 'PRODUCT_MANAGER_RUN_SESSION=1');
  const unmarked = sidebarConversation(join(dir, 'unmarked.jsonl'), 'The run marks a session with PRE_APPROVED_RUN_SESSION=1 in its prompt.');
  const missing = join(dir, 'missing.jsonl');
  const REFUSALS = [
    'a pre-approved run session publishes only from a job branch, and HEAD is "main"',
    `${UNREADABLE_MARK}its transcript could not be read (ENOENT)`,
    `${UNREADABLE_MARK}the hook payload names no transcript`,
    'a desktop app session whose run mark cannot be read is refused a call whose hook payload is unparseable',
  ];
  const outcome = (run) => [run.status, REFUSALS.find((reason) => run.stderr.includes(reason)) ?? run.stderr];
  const push = (transcriptPath, marks) => outcome(hookRaw(JSON.stringify({ cwd, transcript_path: transcriptPath, tool_input: { command: 'git push origin job/1' } }), marks));

  assert.deepEqual({
    preApprovedLine: push(preApproved, DESKTOP),
    preApprovedLineInATerminal: push(preApproved, {}),
    retiredProductManagerLine: push(retired, DESKTOP),
    unmarked: push(unmarked, DESKTOP),
    unreadable: push(missing, DESKTOP),
    unreadableInATerminal: push(missing, {}),
    noTranscriptNamed: push(undefined, DESKTOP),
    unparseablePayload: outcome(hookRaw('this is not json', DESKTOP)),
    unreadableStillRunsWhatPublishesNothing: outcome(hookRaw(JSON.stringify({ cwd, transcript_path: missing, tool_input: { command: 'git status' } }), DESKTOP)),
  }, {
    preApprovedLine: [2, REFUSALS[0]],
    preApprovedLineInATerminal: [2, REFUSALS[0]],
    retiredProductManagerLine: [0, ''],
    unmarked: [0, ''],
    unreadable: [2, REFUSALS[1]],
    unreadableInATerminal: [0, ''],
    noTranscriptNamed: [2, REFUSALS[2]],
    unparseablePayload: [2, REFUSALS[3]],
    unreadableStillRunsWhatPublishesNothing: [0, ''],
  });
});

// A job/7 checkout whose fetched main enables the run, and the stand-in gh the hook reads the card through.
function markedDeliveryFixture(t, runtime) {
  const { dir, git, hook } = guardFixture(t, runtime, 'job/7');
  git('remote', 'add', 'origin', 'https://github.com/o/fixture.git');
  mkdirSync(join(dir, 'repo/.agents'));
  writeFileSync(join(dir, 'repo/.agents/factory-settings.json'), '{"version":1,"waitForOwner":"when-needed"}');
  git('add', '.agents/factory-settings.json');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'enabled fetched settings');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const gh = standInGh(dir);
  return { gh, push: (marks) => hook('git push -u origin job/7', { PATH: `${gh.bin}${delimiter}${process.env.PATH}`, PRE_APPROVED_RUN_SESSION: RUN_START, ...marks }) };
}

function assertAdmitsMarkedDeliveryPush(t, runtime) {
  const { push } = markedDeliveryFixture(t, runtime);

  const run = push({});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
}

// Oracle: a live native Codex job must have a proven binding before publication, even without launch marks.
// Recurring cost: one disposable Git fixture and bounded hook starts, no network.
test('929 recognizes a Herdr child without a launch mark and refuses missing proven binding', { skip: without('codex') || withoutStandInGh }, (t) => {
  const { dir, hookRaw } = guardFixture(t, 'codex', 'job/7');
  const root = join(dir, 'repo');
  const gh = standInGh(dir);
  const readTerminal = ['get', 't14g', '--json'];
  const jobArgv = ['codex', '--no-daemon', '--enable', 'default_mode_request_user_input', '--', 'scratch job'];
  const terminal = {
    address: 't14g', state: 'live', cwd: root, created_ms: 1795090122648, parent: 't9y', pid: 1210,
    labels: {
      'fabraik.role': 'job', 'fabraik.runtime': 'codex', 'fabraik.card': '7', 'fabraik.runstart': RUN_START,
      'fabraik.space': 'sp1', 'herdr.space': 'sp1', 'herdr.tab': 'tbjob7',
    },
    foreground: {
      pid: 1210, name: 'codex', argv: jobArgv, cwd: root,
    },
  };
  const hcCalls = standInHerdrRead(dir, gh.bin, 'hc', [[readTerminal, terminal]]);

  const state = join(dir, 'state');
  const codexHome = join(dir, 'codex');
  const sessionId = '123e4567-e89b-42d3-a456-426614174000';
  const sessions = join(codexHome, 'sessions', '2026', '11', '19');
  const transcript = join(sessions, `rollout-2026-11-19T12-00-00-${sessionId}.jsonl`);
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(sessions, { recursive: true });
  writeFileSync(transcript, '');
  const nativeEnv = {
    PATH: gh.bin + delimiter + process.env.PATH, XDG_STATE_HOME: state, CODEX_HOME: codexHome,
    HC_TERMINAL_ID: terminal.address, HC_SESSION: 'fixture-only',
  };
  const run = (cmd, marks = {}) => hookRaw(JSON.stringify({
    cwd: root, session_id: sessionId, transcript_path: transcript,
    tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_use_id: 'tool-929', tool_input: { cmd },
  }), { ...nativeEnv, FABRAIK_COORDINATED_JOB: undefined, ...marks });

  const merge = 'gh pr merge --auto --squash --delete-branch 12';
  const ordinary = run(merge, { HC_TERMINAL_ID: undefined, HC_SESSION: undefined });
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.deepEqual(hcCalls(), [], 'an ordinary Codex session needs no Herdr lookup');
  const harmless = run('git status');
  assert.equal(harmless.status, 0, harmless.stderr);

  for (const mark of [undefined, '2026-11-05T12:00:00Z']) {
    const previousReads = hcCalls().length;
    const refused = run(merge, { PRE_APPROVED_RUN_SESSION: mark });
    assert.deepEqual(gh.calls(), [], 'publication must be held before any GitHub call');
    assertNativeRefusal(refused, /Codex Herdr/i);
    assert.match(refused.stderr, /binding/i);
    assert.match(refused.stderr, /missing|unverified|unavailable|could not be verified/i);
    assert.deepEqual(hcCalls().slice(previousReads), [readTerminal], 'the hook must read the actual native terminal');
  }

  const beforePush = hcCalls().length;
  const plainPush = run('git push --dry-run origin job/7');
  assert.deepEqual(hcCalls().slice(beforePush), [readTerminal]);

  const readParent = ['get', 't9y', '--json'];
  const unlabelledTerminal = { ...terminal, argv: jobArgv, labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbjob7' } };
  const parent = {
    address: 't9y', state: 'live', cwd: root, created_ms: 1795090100000, argv: ['codex', '--no-daemon'], pid: 1200,
    status: { app: 'codex', state: 'working' }, labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbc' },
    foreground: { name: 'codex', argv: ['codex', '--no-daemon'], pid: 1200, cwd: root },
  };
  const missingLabelCalls = standInHerdrRead(dir, gh.bin, 'hc', [[readTerminal, {
    ...unlabelledTerminal,
    argv: ['/usr/bin/env', `PRE_APPROVED_RUN_SESSION=${RUN_START}`, 'PRE_APPROVED_RUN_CARD=7', 'FABRAIK_COORDINATED_JOB=1', ...jobArgv],
  }], [readParent, parent]]);
  // The local project roster lists the Coordinator and job 7 in separate tabs.
  const appCalls = standInHerdrRead(dir, gh.bin, 'herdr-app', [[['ls'], { spaces: [{
    id: 'sp1', name: 'repo', folder: root, machine: null, active: true, tabs: [
      { id: 'tbc', name: 'Coordinator', terminals: [{ terminal: 't9y' }] },
      { id: 'tbjob7', name: 'job 7', terminals: [{ terminal: 't14g' }] },
    ],
  }] }]]);
  const beforeMerge = missingLabelCalls().length;
  const missingLabels = run(merge);
  const nativeReads = missingLabelCalls().slice(beforeMerge);
  assert.deepEqual(nativeReads[0], readTerminal);
  const rosterReads = appCalls();
  assert.deepEqual(gh.calls(), [], 'both publication attempts must be held before any GitHub call');
  assert.deepEqual(readdirSync(state), [], 'classification cannot create private binding state');
  assert.deepEqual({ plainPush: plainPush.status, missingLabels: missingLabels.status }, { plainPush: 2, missingLabels: 2 });
  for (const refused of [plainPush, missingLabels]) assert.match(refused.stderr, /Codex Herdr job binding is unavailable/i);
  assert.deepEqual(rosterReads, [['ls']], 'a terminal with lost labels must be checked against its project roster');

  if (process.platform === 'linux' && (SETTINGS.herdr || CANONICAL_ROOT)) {
    const lead = join(state, 'fabraik-lead');
    const delivery = join(lead, 'codex-delivery');
    mkdirSync(lead, { mode: 0o700 });
    mkdirSync(delivery, { mode: 0o700 });
    const key = createHash('sha256').update(root + '\0t14g').digest('hex');
    symlinkSync(join(ROOT, 'scripts/lib/coordinator.mjs'), join(root, 'scripts/lib/coordinator.mjs'));
    writeFileSync(join(delivery, 'bind-' + key + '.json'), JSON.stringify({
      version: 1, root, repositoryId: 'R_1', card: 7, runStart: RUN_START,
      terminalAddress: 't14g', terminalCreatedMs: terminal.created_ms, parentAddress: 't9y', threadId: sessionId,
    }), { mode: 0o600 });

    const previousReads = missingLabelCalls().length;
    const knownBindingCalls = standInHerdrRead(dir, gh.bin, 'hc', [[readTerminal, unlabelledTerminal], [readParent, parent]]);
    const knownBinding = run(merge);
    assert.equal(knownBinding.status, 2);
    assert.match(knownBinding.stderr, /Codex Herdr job binding is unavailable/i);
    assert.deepEqual(knownBindingCalls().slice(previousReads), [readTerminal]);
    assert.deepEqual(appCalls().slice(rosterReads.length), [['ls']], 'a private binding must also match the local project roster');
    assert.deepEqual(gh.calls(), [], 'publication must be held before any GitHub call');
  }
});

// Oracle: card 967's rule that only the owner removes the show-me-first marker. A Codex Herdr job whose delivery binding
// cannot be read, here a Bash call from the integration root that holds no binding for its terminal, is still a Herdr
// job, so the real hook refuses its removal of the marker before any GitHub call and still admits removing another label.
// Recurring cost: one disposable Git fixture and bounded hook starts, no network.
test('967 a Codex Herdr job whose binding cannot be read never clears the show-me-first marker', { skip: without('codex') || withoutStandInGh }, (t) => {
  const { dir, hookRaw } = guardFixture(t, 'codex', 'main');
  const root = join(dir, 'repo');
  const gh = standInGh(dir);
  const readTerminal = ['get', 't14g', '--json'];
  const jobArgv = ['codex', '--no-daemon', '--enable', 'default_mode_request_user_input', '--', 'scratch job'];
  const hcCalls = standInHerdrRead(dir, gh.bin, 'hc', [[readTerminal, {
    address: 't14g', state: 'live', cwd: root, created_ms: 1795090122648, parent: 't9y', pid: 1210,
    labels: {
      'fabraik.role': 'job', 'fabraik.runtime': 'codex', 'fabraik.card': '7', 'fabraik.runstart': RUN_START,
      'fabraik.space': 'sp1', 'herdr.space': 'sp1', 'herdr.tab': 'tbjob7',
    },
    foreground: { pid: 1210, name: 'codex', argv: jobArgv, cwd: root },
  }]]);
  const state = join(dir, 'state');
  mkdirSync(state, { mode: 0o700 });
  const run = (cmd) => hookRaw(JSON.stringify({
    cwd: root, tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_use_id: 'tool-967', tool_input: { cmd },
  }), {
    PATH: gh.bin + delimiter + process.env.PATH, XDG_STATE_HOME: state, CODEX_HOME: join(dir, 'codex'),
    HC_TERMINAL_ID: 't14g', HC_SESSION: 'fixture-only', FABRAIK_COORDINATED_JOB: undefined,
  });

  const refused = run('gh issue edit 7 --remove-label show-me-first');
  assertNativeRefusal(refused, /a Herdr job never clears the show-me-first marker: the owner removes it/);
  const other = run('gh issue edit 7 --remove-label bug');
  assert.equal(other.status, 0, other.stderr);
  assert.deepEqual(gh.calls(), [], 'the guard reads nothing from GitHub to judge a label edit');
  assert.ok(hcCalls().some((args) => args.join(' ') === readTerminal.join(' ')), 'the hook must read the actual native terminal');
});

function standInHerdrRead(dir, bin, program, replies) {
  const log = join(dir, `${program}-calls.log`);
  const responses = Object.fromEntries(replies.map(([args, reply]) => [JSON.stringify(args), reply]));
  writeFileSync(join(bin, program), `#!/usr/bin/env node
const args = JSON.stringify(process.argv.slice(2));
const responses = ${JSON.stringify(responses)};
process.getBuiltinModule('node:fs').appendFileSync(${JSON.stringify(log)}, args + '\\n');
if (!Object.hasOwn(responses, args)) process.exit(1);
console.log(JSON.stringify(responses[args]));
`, { mode: 0o755 });
  return () => {
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [];
    assert.deepEqual(calls.filter((args) => !Object.hasOwn(responses, args)), [], `${program} must only make known observation calls`);
    return calls.map((args) => JSON.parse(args));
  };
}

// Oracle: a native host bind requires the provider's live foreground process and its open rollout.
// This fixture's plausible native inventory deliberately names a process that does not exist.
test('929 refuses unverifiable Codex Herdr bind callbacks', { skip: without('codex') || withoutStandInGh }, (t) => {
  const { dir, git, hookRaw } = guardFixture(t, 'codex', 'main');
  const root = join(dir, 'repo');
  git('remote', 'add', 'origin', 'https://github.com/o/fixture.git');
  const gh = standInGh(dir);
  const jobArgv = ['codex', '--no-daemon', '--enable', 'default_mode_request_user_input', '--', 'scratch job'];
  const parentArgv = ['codex', '--no-daemon'];
  const terminal = {
    address: 't14g', state: 'live', cwd: root, created_ms: 1795090122648, parent: 't9y',
    argv: jobArgv, pid: 2147483647, status: { app: 'codex', state: 'working' },
    labels: {
      'fabraik.role': 'job', 'fabraik.runtime': 'codex', 'fabraik.card': '7', 'fabraik.runstart': RUN_START,
      'fabraik.space': 'sp1', 'herdr.space': 'sp1', 'herdr.tab': 'tbjob7',
    },
    foreground: { name: 'codex', argv: jobArgv, pid: 2147483647, cwd: root },
  };
  const parent = {
    address: 't9y', state: 'live', cwd: root, created_ms: 1795090100000, argv: parentArgv, pid: 1200,
    status: { app: 'codex', state: 'working' }, labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tbc' },
    foreground: { name: 'codex', argv: parentArgv, pid: 1200, cwd: root },
  };
  const hcCalls = standInHerdrRead(dir, gh.bin, 'hc', [
    [['get', 't14g', '--json'], terminal], [['get', 't9y', '--json'], parent],
  ]);
  const appCalls = standInHerdrRead(dir, gh.bin, 'herdr-app', [[['ls'], { spaces: [{
    id: 'sp1', name: 'repo', folder: root, machine: null, active: true, tabs: [
      { id: 'tbc', name: 'Coordinator', terminals: [{ terminal: 't9y' }] },
      { id: 'tbjob7', name: 'job 7', terminals: [{ terminal: 't14g' }] },
    ],
  }] }]]);

  const state = join(dir, 'state');
  const codexHome = join(dir, 'codex');
  const sessions = join(codexHome, 'sessions', '2026', '11', '19');
  const sessionId = '123e4567-e89b-42d3-a456-426614174000';
  const foreignId = '123e4567-e89b-42d3-a456-426614174001';
  const rollout = (id) => join(sessions, `rollout-2026-11-19T12-00-00-${id}.jsonl`);
  const otherCwd = join(root, 'elsewhere');
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(sessions, { recursive: true });
  mkdirSync(otherCwd);
  writeFileSync(rollout(sessionId), '');
  writeFileSync(rollout(foreignId), '');

  const command = 'node scripts/coordinator.mjs bind-job';
  const payload = {
    hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'tool-929', session_id: sessionId,
    cwd: root, transcript_path: rollout(sessionId), tool_input: { command, workdir: root },
  };
  const run = (request) => {
    const result = hookRaw(JSON.stringify(request), {
      PATH: `${gh.bin}${delimiter}${process.env.PATH}`, XDG_STATE_HOME: state, CODEX_HOME: codexHome,
      HC_TERMINAL_ID: 't14g', HC_SESSION: 'fixture-only', CODEX_THREAD_ID: undefined, FABRAIK_COORDINATED_JOB: undefined,
    });
    assert.deepEqual(readdirSync(state), [], 'an unverified callback cannot create private binding state');
    assert.deepEqual(gh.calls(), [], 'the guard cannot use GitHub before verifying the foreground');
    hcCalls();
    appCalls();
    return result;
  };
  const rejected = run(payload);
  assertNativeRefusal(rejected, process.platform === 'darwin'
    ? /native Codex terminal identity is required/i
    : /the live Codex foreground and its open root rollout could not be verified/i);
  assert.ok(hcCalls().some((args) => args.join(' ') === 'get t14g --json'), 'the guard must inspect the addressed native terminal');

  for (const replacement of [
    { tool_name: 'Edit' }, { hook_event_name: 'PostToolUse' }, { tool_use_id: '' }, { session_id: foreignId },
    { agent_id: foreignId }, { agent_type: 'builder' }, { transcript_path: rollout(foreignId) },
    { tool_input: { command, workdir: otherCwd } },
  ]) assertNativeRefusal(run({ ...payload, ...replacement }), /binding|bind-job/i);

  const harmless = run({ ...payload, tool_input: { command: 'git status', workdir: root } });
  assert.equal(harmless.status, 0, harmless.stderr);
  for (const wrapped of [`env ${command}`, `${command} --extra`, `${command} && echo done`]) {
    const result = run({ ...payload, tool_input: { command: wrapped, workdir: root } });
    assert.ok(result.status === 0 || result.status === 2, result.stderr);
  }
});

// Herdr's default core exports the terminal address without the isolated core's session variable.
test('929 preserves ordinary Codex on the default Herdr core', { skip: without('codex') || withoutStandInGh }, (t) => {
  const { dir, hook } = guardFixture(t, 'codex', 'job/7');
  const root = join(dir, 'repo');
  const gh = standInGh(dir);
  const readTerminal = ['get', 't10', '--json'];
  const hcCalls = standInHerdrRead(dir, gh.bin, 'hc', [[readTerminal, {
    address: 't10', state: 'live', cwd: root, labels: {},
    foreground: { name: 'codex', argv: ['codex', '--no-daemon'], cwd: root },
  }]]);
  const merge = 'gh pr merge --auto --squash --delete-branch 12';
  const env = { PATH: `${gh.bin}${delimiter}${process.env.PATH}`, HC_SESSION: undefined, FABRAIK_COORDINATED_JOB: undefined };
  const outside = hook(merge, { ...env, HC_TERMINAL_ID: undefined });
  assert.equal(outside.status, 0, outside.stderr);
  assert.deepEqual(hcCalls(), [], 'an ordinary Codex session outside Herdr needs no native lookup');
  const ordinary = hook(merge, { ...env, HC_TERMINAL_ID: 't10' });
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.deepEqual(hcCalls(), [readTerminal], 'the guard must classify the actual default-core terminal');
  assert.deepEqual(gh.calls(), []);
});

// Oracle: card 770 retires the product manager run, so its mark names no session and restricts none.
test('ANTI-REGRESSION: the Codex guard passes git push unmarked or under the retired product manager mark', { skip: without('codex') }, (t) => {
  const { dir, hookRaw } = guardFixture(t, 'codex', 'main');
  const input = JSON.stringify({ cwd: join(dir, 'repo'), tool_input: { command: 'git push origin job/1' } });

  for (const mark of [undefined, '1']) {
    const ordinary = hookRaw(input, { PRODUCT_MANAGER_RUN_SESSION: mark });
    assert.equal(ordinary.status, 0, ordinary.stderr);
    assert.equal(ordinary.stderr, '');
  }
});

test('ANTI-REGRESSION: the Codex guard refuses a call whose hook payload is unreadable under the pre-approved mark', { skip: without('codex') }, (t) => {
  const { hookRaw } = guardFixture(t, 'codex', 'main');

  const unreadable = hookRaw('this is not json', { PRE_APPROVED_RUN_SESSION: RUN_START });
  assert.equal(unreadable.status, 2, unreadable.stderr);
  assert.ok(unreadable.stderr.includes('a pre-approved run session'), unreadable.stderr);
});

test('ANTI-REGRESSION: both guards refuse an unparseable payload or one holding no string command under the pre-approved mark, and pass it unmarked (Claude)', { skip: without('claude') }, (t) => {
  const { dir, hookRaw } = guardFixture(t, 'claude', 'job/7');
  const noCommand = JSON.stringify({ cwd: join(dir, 'repo'), tool_input: {} });

  const unparseable = hookRaw('this is not json', { PRE_APPROVED_RUN_SESSION: RUN_START });
  assert.equal(unparseable.status, 2, unparseable.stderr);
  assert.ok(unparseable.stderr.includes('a pre-approved run session is refused a call whose hook payload is unparseable'), unparseable.stderr);
  const unparseableUnmarked = hookRaw('this is not json', {});
  assert.equal(unparseableUnmarked.status, 0, unparseableUnmarked.stderr);
  assert.match(unparseableUnmarked.stderr, /unparseable hook payload; rules NOT applied/);

  const refused = hookRaw(noCommand, { PRE_APPROVED_RUN_SESSION: RUN_START });
  assert.equal(refused.status, 2, refused.stderr);
  assert.ok(refused.stderr.includes('a pre-approved run session is refused a call whose hook payload holds no string command'), refused.stderr);
  const unmarked = hookRaw(noCommand, {});
  assert.equal(unmarked.status, 0, unmarked.stderr);
  assert.match(unmarked.stderr, /no string command in hook payload; rules NOT applied/);
});

test('ANTI-REGRESSION: both guards refuse an unparseable payload or one holding no string command under the pre-approved mark, and pass it unmarked (Codex)', { skip: without('codex') }, (t) => {
  const { dir, hookRaw } = guardFixture(t, 'codex', 'job/7');
  const noCommand = JSON.stringify({ cwd: join(dir, 'repo'), tool_input: {} });

  const refused = hookRaw(noCommand, { PRE_APPROVED_RUN_SESSION: RUN_START });
  assert.equal(refused.status, 2, refused.stderr);
  assert.ok(refused.stderr.includes('a pre-approved run session is refused a call whose hook payload holds no string command'), refused.stderr);
  const unmarked = hookRaw(noCommand, {});
  assert.equal(unmarked.status, 0, unmarked.stderr);
  assert.equal(unmarked.stderr, '');
});

// Builds a coordinated Claude job whose fetched main commits the given settings text, and returns its committed head
// and pinned workflow root.
function coordinatedJobFixture(t, settingsText) {
  const { dir, git, hook } = guardFixture(t, 'claude', 'job/7');
  git('remote', 'add', 'origin', 'https://github.com/o/fixture.git');
  mkdirSync(join(dir, 'repo/.agents'));
  const settings = join(dir, 'repo/.agents/factory-settings.json');
  writeFileSync(settings, settingsText);
  // The coordinated job's verified workflow version: the commit holds the shared contracts its drift check compares.
  cpSync(join(ROOT, '.claude/settings.json'), join(dir, 'repo/.claude/settings.json'));
  writeFileSync(join(dir, 'repo/scripts/lib/delivery-lane-contract.test.mjs'), '// The fixture delivery-lane contract.\n');
  const commit = (message) => git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message);
  git('add', '.agents/factory-settings.json', '.claude/settings.json', 'scripts/lib/workflow-pin.mjs', 'scripts/lib/delivery-lane-contract.test.mjs');
  commit('fetched settings');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const head = git('rev-parse', 'HEAD');
  const log = t.mock.method(console, 'log', () => {});
  repairWorkflowSnapshot({ cwd: join(dir, 'repo'), commit: head });
  log.mock.restore();
  const pinned = { FABRAIK_WORKFLOW_ROOT: join(workflowStore(join(dir, 'repo')), head) };
  return { dir, git, hook, settings, commit, head, pinned };
}

// A coordinated Claude job whose fetched main commits the given settings text, its card carrying show-me-first, and the
// pinned merge of its clear, reviewed head under the given marks.
function markedMerge(t, settingsText) {
  const { dir, hook, head, pinned } = coordinatedJobFixture(t, settingsText);
  const writeUp = [
    '## Not done', '', 'Nothing', '',
    '## Merge Danger', '', 'Undo: easy, a later commit reverts it.', 'Reach: narrow, one file.', '',
    '## Evidence', '', 'no visual change', '', 'Passed: focused tests and lint.', 'Failed: none', 'Untested: none',
    `Reviewed commit: ${head}`, '',
    '## Review', '', 'Review: tier=sign-off rounds=1 raised=0 fixed=0 dismissed=0 deferred=0', '',
  ].join('\n');
  const folder = join(dir, 'repo/.claude/worklog', `job_7-review-${head}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'body.md'), writeUp);
  const gh = standInGh(dir, { pull: { head, base: head, body: writeUp }, labels: ['show-me-first'] });
  return (marks) => hook(`gh pr merge --squash --delete-branch --match-head-commit ${head} 12`, {
    PATH: `${gh.bin}${delimiter}${process.env.PATH}`, PRE_APPROVED_RUN_SESSION: RUN_START, ...pinned, ...marks,
  });
}
const SHOW_ME_FIRST_HOLD = 'a pre-approved run session merges nothing while a wait reason holds for HEAD: show-me-first';

// The expected outcomes come from card #967's rule that a Herdr job reads no note, receipt, menu answer or comment as
// approval: only its card's show-me-first marker holds it, and the guard learns the job is coordinated from
// FABRAIK_COORDINATED_JOB=1 in its environment. Card #1201 keeps that hold for every run session through the card's
// show-me-first marker, so the same merge without the mark is held too.
// Recurring cost: one disposable Git fixture and two hook starts, no network.
test('ANTI-REGRESSION: a run session, coordinated or not, merges nothing while its card carries show-me-first', { skip: without('claude') || withoutStandInGh }, (t) => {
  const merge = markedMerge(t, '{"version":1,"waitForOwner":"when-needed","herdr":true}');

  const coordinated = merge({ FABRAIK_COORDINATED_JOB: '1' });
  assert.equal(coordinated.status, 2, coordinated.stderr);
  assert.ok(coordinated.stderr.includes(SHOW_ME_FIRST_HOLD), coordinated.stderr);
  const uncoordinated = merge({ FABRAIK_COORDINATED_JOB: undefined });
  assert.equal(uncoordinated.status, 2, uncoordinated.stderr);
  assert.ok(uncoordinated.stderr.includes(SHOW_ME_FIRST_HOLD), uncoordinated.stderr);
});

// new behaviour: card #1201 cuts the fetched settings read, so a coordinated job is a Herdr job by its mark alone and its
// show-me-first card holds its merge whatever fetched main's settings say.
// Recurring cost: one disposable Git fixture and one hook start with a stand-in gh, no network.
test("1057 a coordinated job is held by show-me-first whatever fetched main's settings say", { skip: without('claude') || withoutStandInGh }, (t) => {
  const merge = markedMerge(t, '{"version":1,"waitForOwner":"always"}');

  const coordinated = merge({ FABRAIK_COORDINATED_JOB: '1' });
  assert.equal(coordinated.status, 2, coordinated.stderr);
  assert.ok(coordinated.stderr.includes(SHOW_ME_FIRST_HOLD), coordinated.stderr);
});

test('ANTI-REGRESSION: the real Claude hook admits a marked delivery push for its own card at when-needed',{ skip: without('claude') || withoutStandInGh }, (t) => {
  assertAdmitsMarkedDeliveryPush(t, 'claude');
});

test('ANTI-REGRESSION: the real Codex hook admits a marked delivery push for its own card at when-needed',{ skip: without('codex') || withoutStandInGh }, (t) => {
  assertAdmitsMarkedDeliveryPush(t, 'codex');
});

// The coordinator's continue session carries the card its phase names beside the run start, and publishes only that card.
function assertRefusesOtherCardOfContinueSession(t, runtime) {
  const { gh, push } = markedDeliveryFixture(t, runtime);

  const other = push({ PRE_APPROVED_RUN_CARD: '8' });
  assert.equal(other.status, 2, other.stderr);
  assert.ok(other.stderr.includes('publishes only its bound card'), other.stderr);
  assert.deepEqual(gh.calls(), [], 'the refusal comes before any gh call');

  const own = push({ PRE_APPROVED_RUN_CARD: '7' });
  assert.equal(own.status, 0, own.stderr);
}

// Recurring cost: one disposable Git fixture and two hook starts with a stand-in gh, no network.
test('ANTI-REGRESSION: the real Claude hook refuses a delivery push for a card other than the bound card of a continue session', { skip: without('claude') || withoutStandInGh }, (t) => {
  assertRefusesOtherCardOfContinueSession(t, 'claude');
});

// Recurring cost: one disposable Git fixture and two hook starts with a stand-in gh, no network.
test('ANTI-REGRESSION: the real Codex hook refuses a delivery push for a card other than the bound card of a continue session', { skip: without('codex') || withoutStandInGh }, (t) => {
  assertRefusesOtherCardOfContinueSession(t, 'codex');
});

// Recurring cost: one disposable Git fixture, two small conversation files and three hook starts, no network.
test('ANTI-REGRESSION: the Claude guard refuses a call holding no string command in a desktop app card session and where its run mark cannot be read, and passes it unmarked', { skip: without('claude') }, (t) => {
  const { dir, hookRaw } = guardFixture(t, 'claude', 'job/7');
  const noCommand = (transcriptPath) => hookRaw(JSON.stringify({ cwd: join(dir, 'repo'), transcript_path: transcriptPath, tool_input: {} }), DESKTOP);

  const cardSession = noCommand(sidebarConversation(join(dir, 'card-7.jsonl'), `PRE_APPROVED_RUN_SESSION=${RUN_START}`));
  assert.equal(cardSession.status, 2, cardSession.stderr);
  assert.ok(cardSession.stderr.includes('a pre-approved run session is refused a call whose hook payload holds no string command'), cardSession.stderr);

  const unreadable = noCommand(join(dir, 'missing.jsonl'));
  assert.equal(unreadable.status, 2, unreadable.stderr);
  assert.ok(unreadable.stderr.includes('a desktop app session whose run mark cannot be read is refused a call whose hook payload holds no string command'), unreadable.stderr);

  const unmarked = noCommand(sidebarConversation(join(dir, 'unmarked.jsonl'), 'No mark.'));
  assert.equal(unmarked.status, 0, unmarked.stderr);
  assert.match(unmarked.stderr, /no string command in hook payload; rules NOT applied/);
});

// The sidebar card session of card 7: no environment mark, the pre-approved mark a line of its first message.
// Oracle: the card's criterion and publishCheck's own refusals, which the environment-marked tests pin separately.
// Recurring cost: one disposable Git fixture, one stand-in gh folder and three hook starts, no network.
test('ANTI-REGRESSION: a sidebar card session publishes only its own card at when-needed', { skip: without('claude') || withoutStandInGh }, (t) => {
  const { dir, git, hookRaw } = guardFixture(t, 'claude', 'job/7');
  const cwd = join(dir, 'repo');
  git('remote', 'add', 'origin', 'https://github.com/o/fixture.git');
  mkdirSync(join(cwd, '.agents'));
  writeFileSync(join(cwd, '.agents/factory-settings.json'), '{"version":1,"waitForOwner":"when-needed"}');
  git('add', '.agents/factory-settings.json');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'enabled fetched settings');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const conversation = sidebarConversation(join(dir, 'card-7.jsonl'), `PRE_APPROVED_RUN_SESSION=${RUN_START}`);
  const run = (command, gh) => hookRaw(JSON.stringify({ cwd, transcript_path: conversation, tool_input: { command } }), { ...DESKTOP, PATH: `${gh.bin}${delimiter}${process.env.PATH}` });
  const gh = standInGh(dir);

  const ownCard = run('git push -u origin job/7', gh);
  assert.equal(ownCard.status, 0, ownCard.stderr);
  assert.equal(ownCard.stderr, '');

  for (const elsewhere of ['git push -u origin job/8', 'git push origin HEAD:main']) {
    const refused = run(elsewhere, gh);
    assert.equal(refused.status, 2, `${elsewhere}: ${refused.stderr}`);
    assert.ok(refused.stderr.includes('a pre-approved run session pushes only its own branch'), `${elsewhere}: ${refused.stderr}`);
  }
});

function nativeRunFixture(dir, git, hookRaw) {
  const worktree = join(dir, 'job-7');
  git('worktree', 'add', '-q', '-b', 'job/7', worktree);
  const privateGitDir = git('-C', worktree, 'rev-parse', '--path-format=absolute', '--git-dir');
  const designationDir = join(dir, 'repo', '.git', 'fabraik-app-run');
  mkdirSync(designationDir);
  const digest = createHash('sha256').update(realpathSync.native(worktree), 'utf8').digest('hex');
  const designationPath = join(designationDir, `${digest}.session`);
  const bindingPath = join(privateGitDir, 'fabraik-app-run.json');
  const sessionId = '123e4567-e89b-42d3-a456-426614174000';
  const record = { sessionId, kind: 'pre-approved', runStart: RUN_START, card: 7 };
  /** @param {{ designation?: string | null, binding?: string | null }} [pair] */
  const setPair = ({ designation = `${sessionId}\n`, binding = JSON.stringify(record) } = {}) => {
    /** @type {[string, string | null][]} */
    const records = [[designationPath, designation], [bindingPath, binding]];
    for (const [path, content] of records) {
      if (content === null) rmSync(path, { force: true });
      else writeFileSync(path, content);
    }
  };
  const payload = (cmd, workdir = worktree) => ({ session_id: sessionId, cwd: worktree, tool_input: { cmd, workdir } });
  const call = (input, marks) => hookRaw(input, marks, worktree);
  const run = (input, marks) => call(JSON.stringify(input), marks);
  return { worktree, designationPath, bindingPath, record, setPair, payload, call, run };
}

const NATIVE_UNAVAILABLE = /^Blocked: a native app run connection is unavailable/m;
const NATIVE_METADATA = /^Blocked: a native app run session must leave its binding metadata to the coordinator/m;

function assertNativeRefusal(run, reason) {
  assert.equal(run.status, 2, run.stderr || 'the hook did not refuse the command');
  assert.match(run.stderr, reason);
}

test('ANTI-REGRESSION: a native run keeps publication restrictions when its connection metadata is unavailable', { skip: without('codex') }, async (t) => {
  const { dir, git, hookRaw } = guardFixture(t, 'codex', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'initial commit');
  const { designationPath, bindingPath, record, setPair, payload, call, run } = nativeRunFixture(dir, git, hookRaw);
  const push = payload('git push -u origin job/7');
  const status = payload('git status');
  const absent = { designation: null, binding: null };

  await t.test('matched pair permits status and refuses a push with no readable origin', () => {
    setPair();
    const read = run(status);
    assert.equal(read.status, 0, read.stderr);
    assertNativeRefusal(run(push), /a pre-approved run session publishes nothing: origin remote is unreadable/);
  });
  await t.test('both records absent preserves ordinary publishing', () => {
    setPair(absent);
    const ordinary = run(push);
    assert.equal(ordinary.status, 0, ordinary.stderr);
    assert.equal(ordinary.stderr, '');
  });

  const corrupt = 'NATIVE-CONNECTION-CORRUPT-SENTINEL';
  /** @type {[string, { designation?: string | null, binding?: string | null }, Record<string, unknown>?, RegExp?][]} */
  const refusals = [
    ['designation only', { binding: null }],
    ['binding only', { designation: null }],
    ['invalid binding JSON', { binding: corrupt }],
    ['wrong binding schema', { binding: JSON.stringify({ ...record, unexpected: true }) }],
    ['invalid binding timestamp', { binding: JSON.stringify({ ...record, runStart: '2026-13-04T12:00:00Z' }) }],
    ['wrong payload session ID', {}, { ...push, session_id: '123e4567-e89b-42d3-a456-426614174001' }],
    ['missing payload session ID', {}, { ...push, session_id: undefined }],
    ['missing command', {}, { ...push, tool_input: { workdir: push.tool_input.workdir } },
      /^Blocked: a native app run session is refused a call whose hook payload holds no string command/m],
    ['mismatched payload session cwd', {}, { ...push, cwd: join(dir, 'repo') }],
  ];
  for (const [name, pair, input = push, reason = NATIVE_UNAVAILABLE] of refusals) await t.test(name, () => {
    setPair(pair);
    const result = run(input);
    assert.ok(!result.stderr.includes(corrupt), 'the corrupt binding value reached stderr');
    assertNativeRefusal(result, reason);
  });
  await t.test('malformed payload', () => {
    setPair();
    assertNativeRefusal(call('this is not json'), NATIVE_UNAVAILABLE);
  });
  await t.test('matched pair with an inherited run mark', () => {
    setPair();
    assertNativeRefusal(run(push, { PRODUCT_MANAGER_RUN_SESSION: '1' }), NATIVE_UNAVAILABLE);
  });
  await t.test('binding only with Git unavailable', () => {
    setPair({ designation: null });
    const PATH = join(dir, 'empty-bin');
    mkdirSync(PATH);
    const marks = { PATH };
    const read = run(status, marks);
    assert.equal(read.status, 0, read.stderr);
    assertNativeRefusal(run(push, marks), NATIVE_UNAVAILABLE);
  });
  await t.test('direct removal of the named connection metadata', () => {
    setPair();
    const removal = payload(`rm "${designationPath}" "${bindingPath}"`);
    const matched = run(removal);
    setPair({ designation: null });
    const bindingOnly = run(removal);
    setPair(absent);
    const ordinary = run(removal);
    assert.equal(ordinary.status, 0, ordinary.stderr);
    assert.equal(ordinary.stderr, '');
    for (const result of [matched, bindingOnly]) assertNativeRefusal(result, NATIVE_METADATA);
  });
});

test('ANTI-REGRESSION: a native pre-approved job publishes only its bound worktree and card at when-needed', { skip: without('codex') || withoutStandInGh }, async (t) => {
  const { dir, git, hookRaw } = guardFixture(t, 'codex', 'main');
  git('remote', 'add', 'origin', 'https://github.com/o/fixture.git');
  const settings = join(dir, 'repo', '.agents', 'factory-settings.json');
  mkdirSync(dirname(settings));
  writeFileSync(settings, '{"version":1,"waitForOwner":"when-needed"}');
  git('add', '.agents/factory-settings.json');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'enabled fetched settings');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const { worktree, setPair, payload, run } = nativeRunFixture(dir, git, hookRaw);
  const push = 'git push -u origin job/7';
  const gh = standInGh(dir);
  const withGh = ({ bin }) => ({ PATH: `${bin}${delimiter}${process.env.PATH}` });

  await t.test('bound job admits its push', () => {
    setPair();
    const result = run(payload(push), withGh(gh));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
  });
  await t.test('same branch in another linked worktree', (t) => {
    setPair();
    const other = join(dir, 'other-worktree');
    git('worktree', 'add', '-q', '--detach', other, 'job/7');
    // Share the branch only for the contrast so the old branch check accepts both worktrees.
    t.after(() => git('-C', other, 'switch', '-q', '--detach', 'HEAD'));
    git('-C', other, 'symbolic-ref', 'HEAD', 'refs/heads/job/7');
    const before = gh.calls().length;
    const result = run(payload(push, other), withGh(gh));
    assert.equal(gh.calls().length, before, 'worktree refusal precedes GitHub reads');
    assertNativeRefusal(result, /\bbound worktree\b/);
  });
  await t.test('same worktree on another card branch', (t) => {
    setPair();
    t.after(() => git('-C', worktree, 'switch', '-q', 'job/7'));
    git('-C', worktree, 'switch', '-q', '-c', 'job/8');
    const otherCardDir = join(dir, 'other-card');
    mkdirSync(otherCardDir);
    const otherCard = standInGh(otherCardDir);
    const result = run(payload('git push -u origin job/8'), withGh(otherCard));
    assert.deepEqual(otherCard.calls(), [], 'card refusal precedes GitHub reads');
    assertNativeRefusal(result, /\bbound card\b/);
  });
});

// Pins the independently reviewed workflow, including its job-level branch condition.
// Recurring cost: one file read and hash; update only after configuration review.
test('ANTI-REGRESSION: the sweep scope workflow retains its reviewed job gate and execution configuration', {
  skip: !SETTINGS.docSweep && 'the settings file turns the documentation sweep off',
}, () => {
  const workflow = readFileSync(resolve(ROOT, '.github/workflows/sweep-scope.yml'));
  assert.equal(
    createHash('sha256').update(workflow).digest('hex'),
    '0cfbb9d2c02076baf7711da71f28ca2aa42798ff571fa8d69261ae9ffa8401d1',
    'the sweep workflow changed: independently review its configuration before updating this fixed oracle',
  );
});

// Independent oracle for the resume skill's parallel-slice route: Git runs its commands verbatim. Recurring cost: one
// disposable repository and about fifteen Git subprocesses. Remove if builders no longer run parallel slices.
test("the resume skill's parallel-slice commands run while the job branch is checked out", () => {
  const fixture = mkdtempSync(join(tmpdir(), 'workflow-parallel-slice-'));
  const repository = join(fixture, 'repository');
  const jobWorktree = join(fixture, 'job-1421');
  const sliceWorktree = join(fixture, 'slice-1421-parallel');
  const bullet = RESUME.slice(RESUME.indexOf('- Builders work inside the job worktree')).split(/\n- /)[0];
  const commands = [...bullet.matchAll(/`(git [^`]+)`/g)].map(([, command]) =>
    command.replaceAll('<issue>', '1421').replaceAll('<name>', 'parallel').replaceAll('<path>', sliceWorktree));
  for (const command of commands) assert.doesNotMatch(command, /<[^>]+>/, `unfilled placeholder in \`${command}\``);
  const argvs = commands.map((command) => command.split(/\s+/).slice(1));
  const [add, merge, remove, deleteBranch] = argvs;
  assert.deepEqual(
    argvs.map((argv) => argv.slice(0, argv[0] === 'merge' ? 1 : 2).join(' ')),
    ['worktree add', 'merge', 'worktree remove', 'branch -d'],
    'the parallel-slice route must cut, merge back, remove the worktree and delete the branch, in that order',
  );
  const env = {
    ...gitEnvironment(),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    // Force the editor on and make it fail, so the skill's merge command must be non-interactive.
    GIT_MERGE_AUTOEDIT: 'yes',
    GIT_EDITOR: 'false',
    GIT_AUTHOR_NAME: 'Workflow Contract Test',
    GIT_AUTHOR_EMAIL: 'contract-test@workflow.invalid',
    GIT_COMMITTER_NAME: 'Workflow Contract Test',
    GIT_COMMITTER_EMAIL: 'contract-test@workflow.invalid',
  };
  const git = (cwd, args) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  const ok = (run, what) => assert.equal(run.status, 0, `${what} failed: ${run.stderr}`);
  const commitFile = (cwd, name) => {
    writeFileSync(join(cwd, name), `${name}\n`);
    ok(git(cwd, ['add', name]), `git add ${name}`);
    ok(git(cwd, ['commit', '-q', '-m', name]), `git commit ${name}`);
    return git(cwd, ['rev-parse', 'HEAD']).stdout.trim();
  };

  try {
    ok(git(fixture, ['init', '-q', repository]), 'git init');
    ok(git(repository, ['commit', '-q', '--allow-empty', '-m', 'fixture baseline']), 'baseline commit');
    ok(git(repository, ['worktree', 'add', '-q', '-b', 'job/1421', jobWorktree]), 'job worktree');

    const jobTip = git(jobWorktree, ['rev-parse', 'job/1421']).stdout.trim();
    ok(git(jobWorktree, add), `git ${add.join(' ')}`);
    assert.equal(git(sliceWorktree, ['rev-parse', 'HEAD']).stdout.trim(), jobTip, 'the slice must start at the job tip');

    const sliceCommit = commitFile(sliceWorktree, 'a.txt');
    commitFile(jobWorktree, 'b.txt');

    ok(git(jobWorktree, merge), `git ${merge.join(' ')}`);
    ok(git(jobWorktree, ['merge-base', '--is-ancestor', sliceCommit, 'job/1421']), 'slice commit on job/1421');

    ok(git(jobWorktree, remove), `git ${remove.join(' ')}`);
    ok(git(jobWorktree, deleteBranch), `git ${deleteBranch.join(' ')}`);
    assert.notEqual(
      git(jobWorktree, ['rev-parse', '--verify', '--quiet', 'refs/heads/slice/1421-parallel']).status,
      0,
      'the slice branch must be deleted',
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

// Independent oracle for the instruction-order contract. Recurring cost: one disposable repository and eight Git
// subprocesses. Remove if closeout no longer relies on Git refusing deletion of a linked branch.
test('Git permits job branch deletion only after its linked worktree is removed', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'workflow-closeout-'));
  const repository = join(fixture, 'repository');
  const worktree = join(fixture, 'job-1350');
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Workflow Contract Test',
    GIT_AUTHOR_EMAIL: 'contract-test@workflow.invalid',
    GIT_COMMITTER_NAME: 'Workflow Contract Test',
    GIT_COMMITTER_EMAIL: 'contract-test@workflow.invalid',
    // Hostile ambient signing config keeps the command-local `commit.gpgsign=false` override load-bearing.
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'commit.gpgSign',
    GIT_CONFIG_VALUE_0: 'true',
    GIT_CONFIG_KEY_1: 'gpg.format',
    GIT_CONFIG_VALUE_1: 'openpgp',
    GIT_CONFIG_KEY_2: 'user.signingKey',
    GIT_CONFIG_VALUE_2: 'workflow-contract-test-missing-key',
  };
  const git = (args) => spawnSync('git', args, { cwd: repository, env, encoding: 'utf8' });

  try {
    assert.equal(spawnSync('git', ['init', '-q', repository]).status, 0);
    assert.equal(git(['-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture baseline']).status, 0);
    assert.equal(git(['worktree', 'add', '-q', '-b', 'job/1350', worktree]).status, 0);

    const refused = git(['branch', '-d', 'job/1350']);
    assert.notEqual(refused.status, 0, 'Git must refuse to delete a branch checked out in a linked worktree');
    assert.match(`${refused.stdout}\n${refused.stderr}`, /checked out|worktree/i);

    const normalizedWorktree = process.platform === 'win32' ? realpathSync.native(worktree) : realpathSync(worktree);
    // Git for Windows prints worktree paths with forward slashes.
    const listedWorktree = process.platform === 'win32' ? normalizedWorktree.replaceAll('\\', '/') : normalizedWorktree;
    const worktreeEntry = new RegExp(`^worktree ${escapeRegExp(listedWorktree)}$`, 'm');
    const beforeRemoval = git(['worktree', 'list', '--porcelain']);
    assert.equal(beforeRemoval.status, 0);
    assert.match(beforeRemoval.stdout, worktreeEntry);

    assert.equal(git(['worktree', 'remove', worktree]).status, 0);
    const afterRemoval = git(['worktree', 'list', '--porcelain']);
    assert.equal(afterRemoval.status, 0);
    assert.doesNotMatch(afterRemoval.stdout, worktreeEntry);

    const deleted = git(['branch', '-d', 'job/1350']);
    assert.equal(deleted.status, 0, deleted.stderr);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

// `git worktree remove` deletes ignored files without refusing, so each status read that precedes one must list them.
test('every worktree status read in closeout also lists ignored files', () => {
  const references = '.agents/skills/closeout/references';
  const files = ['.agents/skills/closeout/SKILL.md', ...readdirSync(resolve(ROOT, references)).sort().map((name) => `${references}/${name}`)];
  const statusReads = files.flatMap((file) => {
    const text = readFileSync(resolve(ROOT, file), 'utf8').replace(/\s+/g, ' ');
    return [...text.matchAll(/`([^`]*)`/g)].map((match) => match[1]).filter((span) => span.includes('status --porcelain'));
  });

  assert.ok(statusReads.length >= 1, 'closeout must read worktree status for a leftover worktree');
  assert.deepEqual(
    statusReads.filter((span) => !span.includes('--ignored=matching')),
    [],
    'a worktree status read in closeout omits ignored files, which `git worktree remove` deletes without refusing',
  );
});

test('every seat that plans, designs, builds or reviews code names the coding standards', () => {
  // The explorer locates code and judges nothing, so it alone need not read the standards.
  const LOCATE_ONLY_SEATS = ['explorer'];
  const STANDARDS_PATH = /docs\/CODING-STANDARDS\.md(?![\w./-])/;
  const missing = [];
  for (const { directory: dir, extension } of PRESENT.map((runtime) => SEATS[runtime])) {
    const seats = readdirSync(resolve(ROOT, dir))
      .filter((name) => name.endsWith(extension))
      .map((name) => name.slice(0, -extension.length));
    assert.ok(seats.length > 0, `${dir} must hold at least one seat charter`);
    for (const exempt of LOCATE_ONLY_SEATS) {
      assert.ok(seats.includes(exempt), `the exempt seat ${exempt} must exist in ${dir}`);
    }
    for (const seat of seats.filter((name) => !LOCATE_ONLY_SEATS.includes(name))) {
      const path = `${dir}/${seat}${extension}`;
      if (!STANDARDS_PATH.test(readFileSync(resolve(ROOT, path), 'utf8'))) missing.push(path);
    }
  }
  assert.deepEqual(missing, [], `these seat charters must name docs/CODING-STANDARDS.md: ${missing.join(', ')}`);
});

// Recurring cost: one read of each seat file per skill. Remove a skill's entry when no seat reads it.
const SKILL_READING_SEATS = {
  'frontend-design': ['architect', 'builder', 'builder-lite', 'builder-max', 'reviewer'],
  'accessibility-review': ['builder', 'builder-lite', 'builder-max'],
};

for (const [skill, readingSeats] of Object.entries(SKILL_READING_SEATS)) {
  test(`exactly the seats that read the ${skill} skill name it, and the resume skill's visual reference names it`, () => {
    const SKILL_PATH = `.agents/skills/${skill}/SKILL.md`;
    const SKILL_TOKEN = `\`${SKILL_PATH}\``;
    for (const { directory: dir, extension } of PRESENT.map((runtime) => SEATS[runtime])) {
      const naming = readdirSync(resolve(ROOT, dir))
        .filter((name) => name.endsWith(extension) && readFileSync(resolve(ROOT, dir, name), 'utf8').includes(SKILL_TOKEN))
        .map((name) => name.slice(0, -extension.length))
        .sort();
      assert.deepEqual(naming, readingSeats, `${dir}: the seats whose charter names ${SKILL_PATH}`);
    }
    const visual = readFileSync(resolve(ROOT, '.agents/skills/resume/references/visual.md'), 'utf8');
    assert.ok(visual.includes(SKILL_TOKEN), `the resume skill's visual reference must name ${SKILL_PATH}`);
  });
}

// Splits markdown into the blocks a session copies into a shell and the prose around them. A block is a fence tagged
// `sh`, `bash` or `shell` or untagged, or an indented code block: a run of lines indented four spaces or a tab that
// follows a blank line. A fence tagged with any other language is skipped; prose keeps every other line, with each
// block's lines blanked so line numbers still match.
const SHELL_FENCE_TAGS = new Set(['sh', 'bash', 'shell', '']);
const INDENTED = /^(?: {4}|\t)/;

function splitMarkdown(markdown) {
  const blocks = [];
  const prose = [];
  const lines = markdown.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const open = lines[index].match(/^([ \t]*)```(\w*)[ \t]*$/);
    if (open) {
      const close = lines.findIndex((line, at) => at > index && /^[ \t]*```[ \t]*$/.test(line));
      assert.notEqual(close, -1, `the fence opened on line ${index + 1} must close`);
      if (SHELL_FENCE_TAGS.has(open[2])) {
        const body = lines.slice(index + 1, close).map((line) => (line.startsWith(open[1]) ? line.slice(open[1].length) : line));
        blocks.push({ line: index + 1, body: body.join('\n') });
      }
      prose.push(...Array(close - index + 1).fill(''));
      index = close;
    } else if (INDENTED.test(lines[index]) && (index === 0 || !lines[index - 1].trim())) {
      let end = index;
      while (end < lines.length && (INDENTED.test(lines[end]) || !lines[end].trim())) end += 1;
      while (!lines[end - 1].trim()) end -= 1;
      const body = lines.slice(index, end).map((line) => line.replace(INDENTED, ''));
      blocks.push({ line: index + 1, body: body.join('\n') });
      prose.push(...Array(end - index).fill(''));
      index = end - 1;
    } else {
      prose.push(lines[index]);
    }
  }
  return { blocks, prose: prose.join('\n') };
}

// Every inline code span in the prose, its line breaks read as spaces; a span never crosses a blank line.
function inlineSpans(prose) {
  const spans = [];
  for (const match of prose.matchAll(/(?<!`)(`+)(?!`)((?:(?!\n[ \t]*\n)[\s\S])*?[^`])\1(?!`)/g)) {
    spans.push({ line: prose.slice(0, match.index).split('\n').length, body: match[2].replace(/\n/g, ' ') });
  }
  return spans;
}

// Everything a skill hands a session to run that isolation would refuse: each shell block's refused shapes, and each
// inline code span's too, since a session also runs a command quoted in prose, except brace expansion: spans also
// quote non-shell code such as the Codex `tools.write_stdin({ ... })` call, whose comma inside braces is not a command.
const SPAN_SHAPES = new Set(['command substitution', 'grouped block', 'control structure', 'more than one command']);

function skillShapeFindings(markdown) {
  const { blocks, prose } = splitMarkdown(markdown);
  const findings = [];
  for (const { line, body } of blocks) {
    const shapes = refusedShapes(body);
    if (shapes.length) findings.push({ where: `the block opened on line ${line}`, body, shapes });
  }
  for (const { line, body } of inlineSpans(prose)) {
    const shapes = refusedShapes(body).filter((shape) => SPAN_SHAPES.has(shape));
    if (shapes.length) findings.push({ where: `the inline span on line ${line}`, body, shapes });
  }
  return findings;
}

// The shapes Claude Code's worktree isolation refuses in one block, or [] when the block is one plain command.
// Continuation lines are joined, then quoted text is dropped: single quotes expand nothing, so a `$(` or `\(`
// inside a jq or GraphQL string is text; double quotes still expand `$(` and backticks, so those are caught first.
// Isolation reads a comma anywhere inside a `{...}` span as brace expansion, through quotes and nested brackets alike.
function refusedShapes(block) {
  const text = block.replace(/\\\n/g, ' ');
  const shapes = new Set();
  let residue = '';
  let quote = '';
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quote === "'") {
      if (char === "'") quote = '';
    } else if (quote === '"') {
      if (char === '\\') at += 1;
      else if (char === '"') quote = '';
      else if (char === '`' || (char === '$' && text[at + 1] === '(')) shapes.add('command substitution');
    } else if (char === "'" || char === '"') {
      quote = char;
      residue += 'Q';
    } else if (char === '\\') {
      at += 1;
      residue += 'E';
    } else {
      residue += char;
    }
  }
  if (/`|\$\(/.test(residue)) shapes.add('command substitution');
  if (/(?:^|[|;&])\s*[{(]/m.test(residue)) shapes.add('grouped block');
  if (/(?:^|[|;&])\s*(?:while|for|until|if|case)\b/m.test(residue)) shapes.add('control structure');
  if (/;|&&|\|\|/.test(residue) || residue.split('\n').filter((line) => line.trim()).length > 1) {
    shapes.add('more than one command');
  }
  let depth = 0;
  for (const char of text) {
    if (char === '{') depth += 1;
    else if (char === '}') depth = Math.max(depth - 1, 0);
    else if (char === ',' && depth > 0) shapes.add('brace expansion');
  }
  return [...shapes];
}

// A pre-approved phase session reads only the files its prompt's row names, so a row that names a missing file, a
// prompt with no row or a phase file in no row leaves that session without its rules. Pins the rows and the links that
// lead to them, never a rule's wording, which fresh review judges. Mutation: drop a file from a row.
// Recurring cost: one read of four references and one listing of their folder.
test('each fixed phase prompt routes to run reference files that exist', () => {
  const reference = (name) => readFileSync(resolve(ROOT, RESUME_REFERENCES, name), 'utf8');
  const links = (text) => [...text.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
  const phase = reference('pre-approved-phase.md');
  const rows = phase.split('\n').filter((line) => line.startsWith('|')).slice(2).map((line) => {
    const [prompt, files] = line.split('|').slice(1, -1);
    return [prompt.trim(), links(files).sort()];
  });
  assert.equal(new Set(rows.map(([prompt]) => prompt)).size, rows.length, 'the table must hold one row for each prompt');
  const routes = Object.fromEntries(rows);
  const routed = new Set(Object.values(routes).flat());
  const phaseFiles = readdirSync(resolve(ROOT, RESUME_REFERENCES)).filter((name) => name.startsWith('pre-approved-') && !['pre-approved-run.md', 'pre-approved-phase.md'].includes(name));
  assert.deepEqual([...routed].sort(), phaseFiles.sort(), 'every phase file must be named in a row, and every named file must exist');
  assert.ok(RESUME.includes('(references/pre-approved-phase.md)'), 'the main file must link the phase reference');
  assert.ok(links(phase).includes('card-session.md'), 'the phase reference must link the card session steps');
  assert.ok(links(reference('runs.md')).includes('card-session.md'), 'the run reference must link the card session steps');
  assert.ok(links(reference('pre-approved-run.md')).includes('pre-approved-phase.md'), 'the pre-approved run reference must link the phase reference');
});

test('the refused-shape check catches each refused shape and passes quoted jq text', () => {
  /** @type {[string, string[]][]} */
  const cases = [
    ['echo "$(git branch --show-current)"', ['command substitution']],
    ['echo `date`', ['command substitution']],
    ['{ echo a; } > out', ['grouped block', 'more than one command']],
    ['( cd x )', ['grouped block']],
    ['while :; do sleep 1; done', ['control structure', 'more than one command']],
    ['cat a | if true', ['control structure']],
    ['a && b', ['more than one command']],
    ['a\nb', ['more than one command']],
    ["gh api \\\n  --jq '\"\\(.x) $(y)\"' > out", []],
    [
      "gh api graphql -f query='mutation($p:ID!,$c:ID!){addSubIssue(input:{issueId:$p,subIssueId:$c}){subIssue{number}}}' -f p=X -f c=Y",
      ['brace expansion'],
    ],
    ['gh api graphql -f query=\'query{repository(owner:"a",name:"b"){id}}\'', ['brace expansion']],
    [
      "gh api graphql -f query='mutation($p:ID!,$c:ID!){addSubIssue(input:{issueId:$p subIssueId:$c}){subIssue{number}}}' -f p=X -f c=Y",
      [],
    ],
    ['gh api repos/{owner}/{repo}/issues/1', []],
  ];
  for (const [block, shapes] of cases) assert.deepEqual(refusedShapes(block), shapes, block);

  const markdown = [
    'Read the branch with `git branch --show-current`, then',
    'run `cd x && make` or `echo $(date)`, but `jq ".a; .b"` is text.',
    'Nor may a span run `(cd x)` or `while true`.',
    '',
    '    git fetch; git status',
    '',
    '```sh',
    'node scripts/board.mjs',
    '```',
  ].join('\n');
  assert.deepEqual(skillShapeFindings(markdown), [
    { where: 'the block opened on line 5', body: 'git fetch; git status', shapes: ['more than one command'] },
    { where: 'the inline span on line 2', body: 'cd x && make', shapes: ['more than one command'] },
    { where: 'the inline span on line 2', body: 'echo $(date)', shapes: ['command substitution'] },
    { where: 'the inline span on line 3', body: '(cd x)', shapes: ['grouped block'] },
    { where: 'the inline span on line 3', body: 'while true', shapes: ['control structure'] },
  ]);
});

// True where the value stands alone, so an adopter's effort `low` is not found inside "below" or "follows", nor a
// model name inside a longer one, and a value that ends a sentence is found.
const copiesValue = (text, value) => new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegExp(value)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9_-])`).test(text);

test('the copied-value check matches a whole value and never a fragment of a longer word', () => {
  assert.equal(copiesValue('The reviewer runs below the author and follows the card.', 'low'), false);
  assert.equal(copiesValue('Effort is low', 'low'), true);
  assert.equal(copiesValue('Effort is `low`', 'low'), true);
  assert.equal(copiesValue('model_reasoning_effort=low', 'low'), true);
  assert.equal(copiesValue('Use example-newer-model-mini here.', 'example-newer-model'), false);
  assert.equal(copiesValue('Use example-older-example-newer-model here.', 'example-newer-model'), false);
  assert.equal(copiesValue('Use example-newer-model here.', 'example-newer-model'), true);
  assert.equal(copiesValue('Effort is low.', 'low'), true);
  assert.equal(copiesValue('Use example-newer-model.', 'example-newer-model'), true);
  assert.equal(copiesValue('Use example-newer-model. Then stop.', 'example-newer-model'), true);
  assert.equal(copiesValue('Use example-newer-model.2 here.', 'example-newer-model'), false);
  assert.equal(copiesValue('Use example-newer-modelo here.', 'example-newer-model'), false);
});

test("the cross-review skill does not copy the reviewer seat's model or effort values", { skip: without('codex') }, () => {
  const skill = readFileSync(resolve(ROOT, '.agents/skills/cross-review/SKILL.md'), 'utf8');
  for (const name of ['reviewer', 'reviewer-supplemental']) {
    const path = `.codex/agents/${name}.toml`;
    const seat = readFileSync(resolve(ROOT, path), 'utf8');
    for (const key of ['model', 'model_reasoning_effort']) {
      const value = seat.match(new RegExp(`^${key} = "([^"]+)"$`, 'm'))?.[1];
      assert.ok(value, `${path} must set ${key}`);
      assert.ok(!copiesValue(skill, value), `cross-review must not copy ${name}'s ${key} value ${value}`);
    }
  }
});

test('AGENTS.md carries one shared workflow region followed by the product headings and the Surfaces table', () => {
  const manual = readFileSync(resolve(ROOT, 'AGENTS.md'), 'utf8');
  const start = '<!-- factory-shared:start -->';
  const end = '<!-- factory-shared:end -->';
  assert.equal(manual.split(start).length - 1, 1, 'AGENTS.md must carry exactly one shared-region start marker');
  assert.equal(manual.split(end).length - 1, 1, 'AGENTS.md must carry exactly one shared-region end marker');
  const startAt = manual.indexOf(start);
  const endAt = manual.indexOf(end);
  assert.ok(startAt < endAt, 'the shared-region start marker must precede its end marker');

  const product = manual.slice(endAt);
  const shapeFault = productTailShapeProblem(product);
  assert.equal(shapeFault, undefined, shapeFault ?? '');

  const surfaces = product.slice(product.search(/^## Surfaces$/m)).split('\n');
  const securityRow = surfaces.find((line) => line.startsWith('|') && line.split('|')[1].trim() === 'security review');
  assert.ok(securityRow, 'the Surfaces table must carry a security review row');
  const targets = [...securityRow.split('|')[2].matchAll(/\]\(([^)#\s]+)[^)]*\)/g)].map((match) => match[1]);
  assert.ok(targets.length > 0, 'the security review row must link the privacy documents');
  for (const target of targets) {
    assert.ok(existsSync(resolve(ROOT, target)), `the security review row links ${target}, which does not exist`);
  }

  assert.ok(Buffer.byteLength(manual) < MANUAL_LIMIT, `AGENTS.md must stay under the ${MANUAL_LIMIT} byte Codex read cap`);
});

test('the profile file carries its four headings and the Conventions table', () => {
  const profile = readFileSync(resolve(ROOT, '.agents/REPOSITORY.md'), 'utf8');
  const shapeFault = profileShapeProblem(profile);
  assert.equal(shapeFault, undefined, shapeFault ?? '');
});

const FIXED_PRODUCT_DOCUMENTS = [
  'GLOSSARY.md',
  'docs/README.md',
  'docs/CODING-STANDARDS.md',
  'docs/TESTING-STRATEGY.md',
  'docs/DESIGN-SYSTEM.md',
  'docs/ISSUE-TRACKER.md',
  'docs/DOC-SWEEP.md',
  'docs/SWEEP-TRIAGE.md',
  '.agents/REPOSITORY.md',
];
const requiredDocuments = (settings) => FIXED_PRODUCT_DOCUMENTS.filter((path) => needNotResolveCause(settings, path) === null);

test('the fixed product documents exist', () => {
  const missing = requiredDocuments(SETTINGS).filter((path) => !existsSync(resolve(ROOT, path)));
  assert.deepEqual(missing, [], `the shared workflow points at these fixed product documents, which are missing: ${missing.join(', ')}`);
});

test('ANTI-REGRESSION: a tree that turns the documentation sweep off need not hold the two sweep manuals, and must still hold every other fixed product document', () => {
  const settings = readSettingsHeader('{"version":1,"seats":{},"docSweep":false}', SETTINGS_PATH);
  assert.deepEqual(requiredDocuments(settings), [
    'GLOSSARY.md',
    'docs/README.md',
    'docs/CODING-STANDARDS.md',
    'docs/TESTING-STRATEGY.md',
    'docs/DESIGN-SYSTEM.md',
    'docs/ISSUE-TRACKER.md',
    '.agents/REPOSITORY.md',
  ]);
});

// Runs the real prepare script in a fresh repository holding a copy of package.json. The environment drops git's
// repository-scoped variables, so an inherited GIT_DIR cannot aim the script at this repository, keeps npm's log
// inside the temporary repository and skips npm's update check, so nothing outside that repository changes.
test('npm install activates the git hooks through the prepare script', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-prepare-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...gitEnvironment(), npm_config_logs_dir: join(root, '.npm-logs'), npm_config_update_notifier: 'false' };
  const run = (command, ...args) => spawnSync(command, args, { cwd: root, encoding: 'utf8', env });
  assert.equal(run('git', 'init', '-q').status, 0);
  cpSync(resolve(ROOT, 'package.json'), join(root, 'package.json'));
  // On Windows npm is npm.cmd, which only a shell can start; the arguments are constants.
  const prepare = spawnSync('npm', ['run', 'prepare'], { cwd: root, encoding: 'utf8', env, shell: process.platform === 'win32' });
  assert.equal(prepare.status, 0, prepare.stderr);
  assert.equal(
    run('git', 'config', '--get', 'core.hooksPath').stdout.trim(),
    '.githooks',
    'package.json scripts.prepare does not set core.hooksPath to .githooks, so `npm install` would not activate the git hooks',
  );
});

// Machinery admission: the friction route. A placement sentence did not hold the main resume and closeout skills'
// size as they grew, so a measured limit per main file replaces it, and one ceiling holds every reference of the two
// skills, which grew the same way. The sentence that AGENTS.md holds in full only the rules every session needs did not
// hold its shared region either. Recurring cost: one closeout read, one AGENTS.md read and one read of each of those
// references.
test('each main skill file, each of its references and the shared region of AGENTS.md stay within their byte limits', () => {
  const closeout = readFileSync(resolve(ROOT, '.agents/skills/closeout/SKILL.md'), 'utf8');
  const sharedRegion = regionText(readFileSync(resolve(ROOT, 'AGENTS.md'), 'utf8'), 'AGENTS.md');
  for (const references of [RESUME_REFERENCES, '.agents/skills/closeout/references']) {
    for (const name of readdirSync(resolve(ROOT, references))) {
      const bytes = Buffer.byteLength(readFileSync(resolve(ROOT, references, name), 'utf8'), 'utf8');
      assert.ok(bytes <= 30000, `${references}/${name} is ${bytes} bytes, over the 30,000-byte limit for a reference file. Split it by the case that reaches it: move the text only one case reads, word for word, into its own file in the same folder, read through a pointer sentence where that case is reached.`);
    }
  }
  for (const [path, text, limit, placement] of [
    ['The shared region of AGENTS.md', sharedRegion, 22000, 'Keep in it only the rules every session needs in full; a rule only some sessions need goes to the home the index under "Sources of truth" names, behind a row of that index.'],
    ['.agents/skills/resume/SKILL.md', RESUME, 40000, 'Keep intake through build in it; text for a later step, an exception, a held card, merging on evidence, batch review, a run or one runtime only belongs in a reference under .agents/skills/resume/references/, read through a pointer sentence where its step or case is reached.'],
    ['.agents/skills/closeout/SKILL.md', closeout, 24000, 'Keep the ordinary closeout of one merged pull request in it; text for a rare branch belongs in a reference under .agents/skills/closeout/references/, read through a pointer sentence that names its condition where that branch is reached.'],
  ]) {
    const bytes = Buffer.byteLength(text, 'utf8');
    assert.ok(bytes <= limit, `${path} is ${bytes} bytes, over the ${limit.toLocaleString('en-US')}-byte limit. ${placement}`);
  }
});

// Recurring cost: none beyond one existence check.
test('the resume tester reference exists', () => {
  assert.ok(existsSync(resolve(ROOT, RESUME_REFERENCES, 'tester.md')), 'references/tester.md does not exist');
});

// new behaviour: the Herdr lead reference names the two cleanup commands a coordinator runs, the retry on each wake and
// the merged-job cleanup. The test pins the command strings only, never the prose around them.
// Recurring cost: one read of the Herdr lead reference.
test('herdr-lead names the retry and the merged-job cleanup commands', () => {
  const lead = readFileSync(resolve(ROOT, RESUME_REFERENCES, 'herdr-lead.md'), 'utf8');
  for (const command of ['node scripts/closeout-cleanup.mjs --retry', 'node scripts/closeout-cleanup.mjs <N> --pr <url> --record <file>']) {
    const named = new RegExp(`(?:^[ \\t]*|\`)${command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\`|$)`, 'm');
    assert.ok(named.test(lead), `herdr-lead.md must name \`${command}\``);
  }
});

// The resume skill names one command for its opening steps. The test pins the command and that its script is
// installed, not the paragraph's wording. Recurring cost: none beyond the existing RESUME read.
test('the resume skill names the one opening command and that script exists', () => {
  const OPENING = 'node scripts/resume-start.mjs <scratch> > <scratch>/resume-start.txt';
  assert.ok(RESUME.includes(OPENING), `the resume skill must name \`${OPENING}\` on one line`);
  assert.ok(existsSync(resolve(ROOT, 'scripts/resume-start.mjs')), 'scripts/resume-start.mjs is not installed');
});

test('the review line has two specified forms, and the template and skills point at them', () => {
  // Hand-written from the owner-approved forms, never extracted from a repo file, so
  // a drift in the template's examples cannot silently redefine what the test accepts.
  const BASE_LINE =
    /^Review: tier=(document|code|sign-off) rounds=([1-9]\d*) raised=(0|[1-9]\d*) fixed=(0|[1-9]\d*) dismissed=(0|[1-9]\d*) deferred=(0|[1-9]\d*)\s*$/;
  const ADD_ON_LINE =
    /^Review: tier=(document|code|sign-off) rounds=([1-9]\d*) raised=(0|[1-9]\d*) fixed=(0|[1-9]\d*) dismissed=(0|[1-9]\d*) deferred=(0|[1-9]\d*) greptile_rounds=(0|[1-9]\d*) greptile_raised=(0|[1-9]\d*) greptile_true=(0|[1-9]\d*)\s*$/;
  /** @param {string | undefined} line @param {string} where */
  const assertValidLine = (line, where) => {
    const m = BASE_LINE.exec(line ?? '') ?? ADD_ON_LINE.exec(line ?? '');
    assert.ok(m, `${where}: example review line ${JSON.stringify(line)} no longer matches either approved form`);
    const [rounds, raised, fixed, dismissed, deferred, gRounds, gRaised, gTrue] = m.slice(2).map(Number);
    assert.equal(
      raised,
      fixed + dismissed + deferred,
      `${where}: example review line has raised not equal to fixed plus dismissed plus deferred`,
    );
    if (m.length === 7) return;
    assert.ok(gRounds <= rounds, `${where}: example review line has greptile_rounds greater than rounds`);
    assert.ok(gRaised <= raised, `${where}: example review line has greptile_raised greater than raised`);
    assert.ok(gTrue <= gRaised, `${where}: example review line has greptile_true greater than greptile_raised`);
    assert.ok(
      gTrue <= fixed + deferred,
      `${where}: example review line has greptile_true greater than fixed plus deferred`,
    );
    assert.ok(
      gRaised - gTrue <= dismissed,
      `${where}: example review line has more false Greptile findings than dismissed`,
    );
    assert.ok(
      gRounds > 0 || gRaised === 0,
      `${where}: example review line has Greptile findings but greptile_rounds=0`,
    );
  };

  const PREFIX = 'Review: tier=sign-off rounds=7 raised=16 fixed=13 dismissed=2 deferred=1';
  assertValidLine(PREFIX, 'base-form fixture');
  assertValidLine(`${PREFIX} greptile_rounds=0 greptile_raised=0 greptile_true=0`, 'no-Greptile add-on fixture');
  assert.throws(
    () => assertValidLine('Review: tier=sign-off rounds=7 raised=17 fixed=13 dismissed=2 deferred=1', 'fixture'),
    /raised not equal to fixed plus dismissed plus deferred/,
    'a base-form line whose raised does not add up was accepted',
  );
  for (const between of [`${PREFIX} greptile_rounds=2`, `${PREFIX} greptile_rounds=2 greptile_raised=1`]) {
    assert.ok(!BASE_LINE.test(between) && !ADD_ON_LINE.test(between), `${between} matches a specified form`);
    assert.throws(() => assertValidLine(between, 'fixture'), /matches either approved form/, `${between} was accepted`);
  }
  /** @type {[string, RegExp][]} */
  const brokenLines = [
    [`${PREFIX} greptile_rounds=8 greptile_raised=1 greptile_true=1`, /greptile_rounds greater than rounds/],
    [`${PREFIX} greptile_rounds=2 greptile_raised=17 greptile_true=1`, /greptile_raised greater than raised/],
    [`${PREFIX} greptile_rounds=2 greptile_raised=1 greptile_true=2`, /greptile_true greater than greptile_raised/],
    [`${PREFIX} greptile_rounds=0 greptile_raised=1 greptile_true=0`, /Greptile findings but greptile_rounds=0/],
    [
      'Review: tier=sign-off rounds=2 raised=1 fixed=0 dismissed=1 deferred=0 greptile_rounds=1 greptile_raised=1 greptile_true=1',
      /greptile_true greater than fixed plus deferred/,
    ],
    [
      'Review: tier=sign-off rounds=2 raised=1 fixed=1 dismissed=0 deferred=0 greptile_rounds=1 greptile_raised=1 greptile_true=0',
      /more false Greptile findings than dismissed/,
    ],
  ];
  for (const [broken, message] of brokenLines) {
    assert.throws(() => assertValidLine(broken, 'fixture'), message, `${broken} was accepted`);
  }

  const template = readFileSync(resolve(ROOT, '.github/pull_request_template.md'), 'utf8');
  const lines = template.split('\n');
  const heading = lines.indexOf('## Review');
  assert.ok(heading >= 0, '.github/pull_request_template.md lost its "## Review" section');
  const next = lines.findIndex((l, i) => i > heading && l.startsWith('<details>'));
  const section = lines.slice(heading, next === -1 ? undefined : next);
  const fences = section.flatMap((l, i) => (l.startsWith('```') ? [i] : []));
  assert.equal(
    fences.length,
    4,
    'the Review section of .github/pull_request_template.md must hold exactly two fenced examples, the base form then the add-on form',
  );
  const [base, addOn] = [section[fences[0] + 1], section[fences[2] + 1]];
  assertValidLine(base, '.github/pull_request_template.md base example');
  assert.ok(BASE_LINE.test(base), 'the first fenced example in .github/pull_request_template.md is not the base form');
  assertValidLine(addOn, '.github/pull_request_template.md add-on example');
  assert.ok(ADD_ON_LINE.test(addOn), 'the second fenced example in .github/pull_request_template.md is not the add-on form');

  assert.deepEqual(
    template
      .replace(/<!--[\s\S]*?-->/g, '')
      .split('\n')
      .filter((l) => BASE_LINE.test(l) || ADD_ON_LINE.test(l)),
    [],
    'the pull request template has a line outside an HTML comment that a parser would read as a real review line',
  );

  for (const [skill, text] of [['.agents/skills/resume', RESUME_CORPUS], ['.agents/skills/closeout/SKILL.md', readFileSync(resolve(ROOT, '.agents/skills/closeout/SKILL.md'), 'utf8')]]) {
    assert.ok(
      text.includes('.github/pull_request_template.md'),
      `${skill} no longer links to .github/pull_request_template.md`,
    );
  }
});

// The carried-receipt slots the pull request template carries, which the template's skeleton test below pins.
// Hand-written from the approved record, never extracted from the template.
const CARRIED_SLOTS = ['Carried from:', 'Changed paths:', 'Carried receipts:'];

// The owner decides on what a collapsed section leaves in view, so each slot is pinned to its section and to its
// side of a collapse. Recurring cost: one read of a small file.
test('the pull request template carries each section and slot once, in order, with the receipts, review findings and decision card collapsed', () => {
  const RECEIPT_TABLE = '| Claim | Construction mode | Focused test | Discrimination proof | Result |';
  const BEFORE = '- **Before:**';
  const AFTER = '  **After:**';
  const REVIEW_SLOT = 'Review: tier= rounds= raised= fixed= dismissed= deferred=';
  const SLOTS = ['Closes #', 'Undo:', 'Reach:', BEFORE, AFTER, 'Passed:', 'Failed:', 'Untested:', RECEIPT_TABLE, ...CARRIED_SLOTS, REVIEW_SLOT, '<details>', '</details>'];
  const lines = readFileSync(resolve(ROOT, '.github/pull_request_template.md'), 'utf8')
    .split('\n')
    .map((line) => line.trimEnd());
  assert.deepEqual(
    lines.filter((line) => line.startsWith('## ') || line.startsWith('<summary>') || SLOTS.includes(line)),
    [
      '## Summary', 'Closes #',
      '## Not done',
      '## Merge Danger', 'Undo:', 'Reach:',
      '## Evidence', BEFORE, AFTER, 'Passed:', 'Failed:', 'Untested:', '<details>', '<summary>Test receipts</summary>', RECEIPT_TABLE, ...CARRIED_SLOTS, '</details>',
      '## Review', REVIEW_SLOT, '<details>', '<summary>Review findings</summary>', '</details>',
      '<details>', '<summary>Decision card</summary>', '</details>',
    ],
    'the pull request template must carry exactly these sections, slots and collapsed sections, in this order',
  );
  // GitHub renders the Markdown inside a collapsed section only after a blank line follows its summary.
  for (const [at, line] of lines.entries()) {
    if (line.startsWith('<summary>')) assert.equal(lines[at + 1], '', `the template's ${line} line must be followed by a blank line`);
  }
  // The retro finds a job's card by this exact line, so a rename would silently empty its card check.
  assert.ok(
    readFileSync(resolve(ROOT, 'docs/WEEKLY-RETRO.md'), 'utf8').includes('<summary>Decision card</summary>'),
    'the weekly retro must find the card by the line the template carries',
  );
});

test('every manifest entry matches the file on disk', () => {
  const { canonical } = readManifest(ROOT);
  const mismatches = verifyManifest(ROOT, undefined, ROOT_SETTINGS_TEXT);
  assert.equal(
    mismatches.length,
    0,
    [
      'These shared workflow files differ from .agents/factory-manifest.json:',
      ...mismatches.map(({ path, expected, actual }) => `  ${path}: recorded ${expected}, found ${actual}`),
      `In an adopter repository, undo the local edit, make the change in the canonical repository (${canonical}), then apply the release that carries it with a release update.`,
      'In the canonical repository, follow .agents/skills/shared-files/SKILL.md#canonical-recording for source/copy staging, automatic commit recording where the local profile supplies it, and explicit recovery with `node scripts/factory-sync.mjs --write`.',
      'For a seat setting, run `node scripts/factory-sync.mjs --render` and commit the seat files with the manifest.',
    ].join('\n'),
  );
});

// Each tracked path under the given directories with its git index mode.
function indexEntries(...directories) {
  const listed = spawnSync('git', ['ls-files', '-s', '--', ...directories], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  return listed.stdout.split('\n').filter(Boolean).map((line) => {
    const [meta, path] = line.split('\t');
    return { mode: meta.split(' ')[0], path };
  });
}

// A symlink does not survive a Windows checkout without developer mode, so every installed skill is a real copy
// that must stay byte-identical to the file it copies.
test('skill copies are byte-identical to their sources and no skill is a symlink', () => {
  const entries = indexEntries('.agents/skills', '.claude/skills', '.agents/upstream');
  const problems = entries
    .filter(({ mode, path }) => mode === '120000' && /^\.(?:agents|claude)\/skills\//.test(path))
    .map(({ path }) => `${path} is a symlink`);
  const under = (prefix) =>
    new Set(entries.filter(({ mode, path }) => mode !== '120000' && path.startsWith(prefix)).map(({ path }) => path.slice(prefix.length)));
  const compare = (copies, copyRoot, sources, sourceRoot) => {
    for (const rest of copies) {
      if (!sources.has(rest)) problems.push(`${copyRoot}${rest} has no ${sourceRoot}${rest}`);
      else if (!readFileSync(resolve(ROOT, copyRoot + rest)).equals(readFileSync(resolve(ROOT, sourceRoot + rest)))) {
        problems.push(`${copyRoot}${rest} differs from ${sourceRoot}${rest}`);
      }
    }
  };
  const agents = under('.agents/skills/');
  const claude = under('.claude/skills/');
  if (PRESENT.includes('claude')) {
    compare(claude, '.claude/skills/', agents, '.agents/skills/');
    compare([...agents].filter((rest) => !claude.has(rest)), '.agents/skills/', claude, '.claude/skills/');
  }

  const skillNames = new Set(entries.filter(({ path }) => path.startsWith('.agents/skills/')).map(({ path }) => path.split('/')[2]));
  for (const { path } of entries) {
    const match = /^(\.agents\/upstream\/[^/]+\/)([^/]+)\/SKILL\.md$/.exec(path);
    if (!match || !skillNames.has(match[2])) continue;
    const [, sourceRoot, name] = match;
    const upstream = new Set([...under(sourceRoot)].filter((rest) => rest.startsWith(`${name}/`)));
    const installed = new Set([...agents].filter((rest) => rest.startsWith(`${name}/`)));
    compare(upstream, sourceRoot, installed, '.agents/skills/');
    compare([...installed].filter((rest) => !upstream.has(rest)), '.agents/skills/', upstream, sourceRoot);
  }
  assert.deepEqual(problems, [], 'every skill is a tracked real copy, byte-identical to its source');
});

// The shared-files skill records each vendored skill's upstream commit. Each hash is the upstream file's at that
// commit, so an edit in place goes red even after the manifest is re-recorded, as does a copy or licence the
// manifest stops listing. `files` sit in all three roots. The `repositoryLicence` is kept once beside a skill whose
// folder carries no licence of its own. A refresh replaces a
// skill's hashes with the new commit's. Recurring cost: one manifest read per skill. Remove a skill's entry when it
// is no longer vendored.
const UPSTREAM_PINS = {
  'frontend-design': {
    roots: [
      '.agents/skills/frontend-design/',
      '.agents/upstream/anthropics-claude-plugins-official/frontend-design/',
      '.claude/skills/frontend-design/',
    ],
    files: {
      'LICENSE.txt': '0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594',
      'SKILL.md': 'd91970639e9f5c37682ac7ab60094d35f1c7c1f38d731bd56396563aee10c1d3',
    },
    repositoryLicence: {},
  },
  'accessibility-review': {
    roots: [
      '.agents/skills/accessibility-review/',
      '.agents/upstream/anthropics-knowledge-work-plugins/accessibility-review/',
      '.claude/skills/accessibility-review/',
    ],
    files: { 'SKILL.md': 'ef42982af0d51238dda2ab16d08626712891bdd41864876c32d1e7b13fb3124f' },
    repositoryLicence: {
      '.agents/upstream/anthropics-knowledge-work-plugins/LICENSE':
        'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
    },
  },
  pr: {
    roots: ['.agents/skills/pr/', '.agents/upstream/mattpocock-skills/pr/', '.claude/skills/pr/'],
    files: {
      'CREDITS.md': 'a7a087127665d7298a72280ef6e19c41ad8404523712a788c8dc3ab414bc2497',
      'SKILL.md': 'ab63f1cf78647389edcd386c9427c5dfca27ed2836930c24773ffee834c19bcd',
      'agents/openai.yaml': '2295b586624db4ef546f3fd4695492f039d941a46d8a1593a702ce3ca511b8ad',
    },
    repositoryLicence: {
      '.agents/upstream/mattpocock-skills/LICENSE':
        '0e7ac423bf2c6e223b7c5b156f8cf72da49d748e56a1641402c31f22ad07dbb5',
    },
  },
};

for (const [skill, { roots, files, repositoryLicence }] of Object.entries(UPSTREAM_PINS)) {
  test(`the ${skill} skill ships unedited, with its licence, to both runtimes`, () => {
    const expected = [
      ...roots.flatMap((root) => Object.entries(files).map(([file, sha256]) => ({ path: root + file, sha256 }))),
      ...Object.entries(repositoryLicence).map(([path, sha256]) => ({ path, sha256 })),
    ];
    const byPath = (a, b) => (a.path < b.path ? -1 : 1);
    assert.deepEqual(
      readManifest(ROOT).entries
        .filter(({ path }) => path.includes(`/${skill}/`) || Object.hasOwn(repositoryLicence, path))
        .sort(byPath),
      expected.sort(byPath),
      'the manifest must list exactly the upstream skill in all three places and its licence, at the upstream hashes',
    );
  });
}

// gitattributes(5): an `eol=lf` rule overrides core.autocrlf, so a hook keeps its LF shebang line on Windows.
const HOOK_DIRECTORIES = ['.githooks', ...PRESENT.map((runtime) => `.${runtime}/hooks`)];
const LF_RULE = '* text eol=lf\n';

test('hook scripts carry the LF rule and the git hooks their run permission', () => {
  const manifest = new Map(readManifest(ROOT).entries.map((entry) => [entry.path, entry]));
  const problems = [];
  for (const directory of HOOK_DIRECTORIES) {
    const tracked = indexEntries(directory);
    const attributes = `${directory}/.gitattributes`;
    if (!tracked.some(({ path }) => path === attributes)) problems.push(`${attributes} is not tracked`);
    else if (readFileSync(resolve(ROOT, attributes), 'utf8') !== LF_RULE) problems.push(`${attributes} is not exactly ${JSON.stringify(LF_RULE)}`);
    if (!manifest.has(attributes)) problems.push(`${attributes} is not a manifest entry`);

    const eol = spawnSync('git', ['ls-files', '--eol', '--', directory], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(eol.status, 0, eol.stderr);
    for (const line of eol.stdout.split('\n').filter(Boolean)) {
      const [meta, path] = line.split('\t');
      if (manifest.has(path) && !meta.startsWith('i/lf ')) problems.push(`${path} is not LF in the index (${meta.trim()})`);
    }
  }
  for (const { mode, path } of indexEntries('.githooks')) {
    if (path === '.githooks/README.md' || path === '.githooks/.gitattributes') continue;
    if (mode !== '100755') problems.push(`${path} has index mode ${mode}, not 100755`);
    if (manifest.get(path)?.executable !== true) problems.push(`${path} manifest entry lacks executable: true`);
  }
  assert.deepEqual(problems, [], 'every hook directory checks out LF and every git hook runs');
});

// A vendored upstream skill or an installed copy of one.
const VENDORED_SKILLS = new Set(
  indexEntries('.agents/upstream').flatMap(({ path }) => /^\.agents\/upstream\/[^/]+\/([^/]+)\/SKILL\.md$/.exec(path)?.slice(1) ?? []),
);
const vendoredCopy = (path) =>
  path.startsWith('.agents/upstream/') || VENDORED_SKILLS.has(/^\.(?:agents|claude)\/skills\/([^/]+)\//.exec(path)?.[1] ?? '');
// The entries the path scan reads: those a tree with these settings installs. Vendored skills and their copies are
// replaced whole and never edited in place, so the scan skips them.
const scannedEntries = (settings, entries) => entries.filter(({ path }) => !vendoredCopy(path) && leftOutCause(settings, path) === null);

// Paths outside the manifest that shared code or prose names in every adopter, each with the reason it may.
const ADOPTER_PATHS = {
  [MANIFEST_PATH]: 'the manifest itself, which lists every shared file but not its own path',
  [SETTINGS_PATH]: 'the repository\'s own settings file, which no manifest lists and the shared settings readers name',
  '.agents/home-projects.json': 'the home marker a home keeps, which the shared Stop hooks and their tests name',
  'package.json': 'the npm scripts every adopter defines and the shared hooks and tests run',
  'src/': 'the product source root every adopter keeps',
  'scripts/lib/board-config.mjs': 'the product board configuration the shared board scripts load',
  'scripts/doc-lint.mjs': 'the doc lint command every adopter runs',
  'scripts/lib/doc-lint.mjs': 'the doc lint core the shared citation and link scans run beside',
  'scripts/lib/doc-lint.test.mjs': 'the doc lint core\'s own test, which every adopter carries with the doc lint',
  '.codex/rules/playwright.rules':
    'the Codex rule that prompts before a browser run, which a repository with a web interface that runs Codex supplies',
  '.codex/config.toml':
    'the owner-controlled Codex project configuration that init/update supplies only when Codex is selected',
  'scripts/gates/': 'optional product hook point, checked for presence',
  'scripts/gates/stop': 'optional product hook point, checked for presence',
  'scripts/gates/pre-commit': 'optional product hook point, checked for presence',
  'scripts/gates/pre-push-main': 'optional product hook point, checked for presence',
  '.agents/cards/': 'the markdown cards folder, which a repository whose board uses markdown cards keeps',
  '.agents/docs-site.json': 'the docs site profile a repository that turns the docs site on keeps',
};
const PATH_TOKEN = /[A-Za-z0-9_.@/*<>{}|$-]+/g;
const PLACEHOLDER = /[*<>{}|$]/;
const FILE_EXTENSION = /\.(?:md|mjs|js|ts|json|jsonc|ya?ml|toml|sh|html|css|txt|csv)$/;
// A `join(` or `resolve(` call's run of string literals after its leading identifier arguments: one path in pieces.
const JOINED_LITERALS =
  /\b(?:join|resolve)\(\s*(?:[A-Za-z_$][\w$.]*\s*,\s*)*((?:'[^'\n]*'|"[^"\n]*")(?:\s*,\s*(?:'[^'\n]*'|"[^"\n]*"))*)/g;
const STRING_LITERAL = /'([^'\n]*)'|"([^"\n]*)"/g;
const RELATIVE_SEGMENT = /(?:^|\/)\.\.?(?:\/|$)/;

// Each path with every ancestor directory, a directory written with a trailing slash.
const withAncestors = (paths) =>
  new Set(paths.flatMap((path) => {
    const parts = path.split('/');
    return [path, ...parts.slice(1).map((_, index) => `${parts.slice(0, index + 1).join('/')}/`)];
  }));

// A shared file reaches every adopter byte for byte, except the seat setting values an adopter's seat settings file
// names, so a path it names must exist there too. A token that is no path of this repository is a fixture or a
// placeholder; one that is, and is neither shared nor a declared adopter path, exists only here.
test('no shared file names a path only this repository has', () => {
  const listed = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  const tracked = withAncestors(listed.stdout.split('\n').filter(Boolean));
  const { entries } = readManifest(ROOT);
  const allowed = withAncestors([
    ...entries.map(({ path }) => path),
    ...FIXED_PRODUCT_DOCUMENTS,
    'AGENTS.md',
    ...Object.keys(ADOPTER_PATHS),
  ]);

  const hits = [];
  for (const entry of scannedEntries(readSettingsHeader(ROOT_SETTINGS_TEXT, SETTINGS_PATH), entries)) {
    const { path } = entry;
    let text = readFileSync(resolve(ROOT, path), 'utf8');
    if ('region' in entry) text = regionText(text, path);
    const joined = [...text.matchAll(JOINED_LITERALS)].map(([, run]) =>
      [...run.matchAll(STRING_LITERAL)].map(([, single, double]) => single ?? double).join('/'));
    const named = new Set();
    for (const raw of [...(text.match(PATH_TOKEN) ?? []), ...joined]) {
      if (PLACEHOLDER.test(raw)) continue;
      // Trailing dots are sentence punctuation, except in a token that ends at a parent-directory segment.
      const token = /(?:^|\/)\.\.$/.test(raw) ? raw : raw.replace(/\.+$/, '');
      if (!token.includes('/') && !FILE_EXTENSION.test(token)) continue;
      // A relative token is read both from the repository root and from the shared file's own directory; one that
      // escapes the root, or names the root itself, names nothing here.
      const fromFile = RELATIVE_SEGMENT.test(token) ? posix.normalize(posix.join(posix.dirname(path), token)) : null;
      for (const candidate of [posix.normalize(token), fromFile]) {
        if (candidate === null || candidate === '.' || candidate === '..' || candidate.startsWith('../')) continue;
        const found = tracked.has(candidate) ? candidate : tracked.has(`${candidate}/`) ? `${candidate}/` : null;
        if (found && !allowed.has(found)) named.add(found);
      }
    }
    for (const token of named) hits.push(`${path}: ${token}`);
  }
  assert.deepEqual(
    hits,
    [],
    'shared files name paths only this repository has; move each such check into a product-owned test the manifest does not list, or name the path neutrally (a placeholder, a glob, or a path no adopter has)',
  );
});

const HOME_MARKER = '.agents/home-projects.json';
const HOME_MARKER_CONTENT = '{"projects":[]}\n';

// Copies the tracked tree of `source` into a scratch checkout with a regular marker committed and returns its path. The
// marker path itself and any entry that is neither a regular file nor a symbolic link (a submodule directory) are not
// copied, so the marker write never goes through a tracked symbolic link. The copy is removed after test `t`.
const copyTrackedTreeWithMarker = (t, source) => {
  const copy = mkdtempSync(join(realpathSync(tmpdir()), 'home-marker-'));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  const git = (...args) => {
    const run = spawnSync('git', args, { cwd: copy, env: gitEnvironment(), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  };
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: source, env: gitEnvironment(), encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  for (const path of listed.stdout.split('\0').filter(Boolean)) {
    if (path === HOME_MARKER || !existsSync(join(source, path))) continue;
    const kind = lstatSync(join(source, path));
    if (!kind.isFile() && !kind.isSymbolicLink()) continue;
    mkdirSync(dirname(join(copy, path)), { recursive: true });
    cpSync(join(source, path), join(copy, path), { verbatimSymlinks: true });
  }
  mkdirSync(dirname(join(copy, HOME_MARKER)), { recursive: true });
  writeFileSync(join(copy, HOME_MARKER), HOME_MARKER_CONTENT);
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.email=test@test.dev', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'copy');
  git('ls-files', '--error-unmatch', '--', HOME_MARKER);
  return copy;
};

// A home keeps the tracked marker `.agents/home-projects.json`, which Fabraik does not. The shared Stop hooks and their
// tests name it, so two shared tests must still judge what they test when the marker is present: the path scan, and
// the hook tests, whose scratch repositories the hook must judge instead of the checkout holding the marker. This
// copies the tracked tree into a scratch checkout with the marker committed and runs each test there. Recurring
// cost on Linux: about 1 second (copying the tracked tree and two nested single-test runs).
test('a checkout holding the home marker passes the home-sensitive shared tests', (t) => {
  const copy = copyTrackedTreeWithMarker(t, ROOT);

  // A host that picks its own reporter would turn off the TAP reporter below; Windows reads any spelling of
  // NODE_OPTIONS, so every spelling goes, with the parent run's test context.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT' && key.toUpperCase() !== 'NODE_OPTIONS'));
  const runNested = (file, title) => {
    const pattern = `^${escapeRegExp(title)}$`;
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', pattern, file], { cwd: copy, env, encoding: 'utf8' });
    const output = `${run.stdout}\n${run.stderr}`;
    assert.equal(run.status, 0, output);
    for (const line of ['# pass 1', '# fail 0', '# skipped 0']) assert.match(output, new RegExp(`^${line}$`, 'm'), `expected "${line}"\n${output}`);
    // A pattern that matches nothing still passes its file wrapper, so the selected test's own line must be there.
    assert.match(output, new RegExp(`^ok \\d+ - ${escapeRegExp(title)}$`, 'm'), `the selected test did not run\n${output}`);
  };
  t.test('the path scan passes', () => runNested('scripts/lib/workflow-contract.test.mjs', 'no shared file names a path only this repository has'));
  t.test('the hook tests judge their scratch repositories', () =>
    runNested('scripts/lib/verify-green.test.mjs', 'product gate: a passing Stop gate runs from the repository root and the hook continues'));
});

// Recurring cost on Linux: well under 1 second (one small scratch repository and its copy).
test('the home-marker copy skips a symlinked marker and a submodule directory, writing its own regular marker', { skip: process.platform === 'win32' && 'creating symbolic links needs a privilege Windows does not always grant' }, (t) => {
  const outside = mkdtempSync(join(realpathSync(tmpdir()), 'home-marker-outside-'));
  const source = mkdtempSync(join(realpathSync(tmpdir()), 'home-marker-source-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const sentinel = join(outside, 'sentinel.json');
  writeFileSync(sentinel, 'sentinel bytes\n');
  const git = (...args) => {
    const run = spawnSync('git', args, { cwd: source, env: gitEnvironment(), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const commit = (message) => git('-c', 'user.email=test@test.dev', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message);
  git('init', '-q');
  writeFileSync(join(source, 'plain.txt'), 'plain\n');
  mkdirSync(join(source, dirname(HOME_MARKER)), { recursive: true });
  symlinkSync(sentinel, join(source, HOME_MARKER));
  git('add', '-A');
  commit('source');
  git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},sub`);
  mkdirSync(join(source, 'sub'));
  commit('gitlink');
  assert.match(git('ls-files', '-s', '--', 'sub'), /^160000 /);

  const copy = copyTrackedTreeWithMarker(t, source);

  assert.equal(readFileSync(sentinel, 'utf8'), 'sentinel bytes\n');
  assert.ok(lstatSync(join(copy, HOME_MARKER)).isFile());
  assert.equal(readFileSync(join(copy, HOME_MARKER), 'utf8'), HOME_MARKER_CONTENT);
  assert.equal(readFileSync(join(copy, 'plain.txt'), 'utf8'), 'plain\n');
  assert.equal(existsSync(join(copy, 'sub')), false);
});

test('ANTI-REGRESSION: the path scan reads no file of the Greptile add-on in a tree that does not turn it on, and still reads every other entry', () => {
  const settings = readSettingsHeader('{"version":1,"seats":{},"greptile":false}', SETTINGS_PATH);
  assert.deepEqual(
    scannedEntries(settings, [{ path: '.greptile/config.json' }, { path: 'docs/README.md' }]).map(({ path }) => path),
    ['docs/README.md'],
  );
});
