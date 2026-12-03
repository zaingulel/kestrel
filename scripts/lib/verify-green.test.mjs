// verify-green.test.mjs — real-shell tests for both runtime Stop gates.
//
// The gate used to `cd "$CLAUDE_PROJECT_DIR"`. Claude Code keeps that value at the project root
// where the session STARTED and moves only the working directory when the session enters a job
// worktree, so for a session working inside `.claude/worktrees/<job>` the hook inspected the CLEAN
// root checkout, matched nothing under `-- src`, and exited 0 IN SILENCE — passing on exactly the
// change it exists to check. Root now comes from `git rev-parse --show-toplevel`, with
// CLAUDE_PROJECT_DIR kept only as the fallback for a run with no work tree under it.
// These tests run both REAL hooks, copied fresh off disk into a scratch checkout apart from this one (a
// home's marker beside them would redirect the root), in scratch git repositories. They preserve
// the runtime-specific root adapters, then distinguish inapplicable, unavailable, clean, and
// completed-with-findings lint outcomes at the shell boundary. The product gate at
// scripts/gates/stop is synthetic here and remains independently observable with or without
// applicable lint evidence; the product's own gate is tested with the product.
//
// Recorded recurring cost of the focused added Stop receipt scenarios on Linux/Node 26: 11.2–18.4 seconds.
// Removal condition: remove with the Stop gates, or replace when the agent runtimes provide an
// equivalent native three-way outcome contract.
//
// Run: node --test scripts/lib/   (or `npm run test:scripts`)

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { posixShell } from './posix-shell.mjs';
import { presentRuntimes } from './runtimes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PRESENT = presentRuntimes(ROOT);
const without = (runtime) => !PRESENT.includes(runtime) && `the settings file names no ${runtime} runtime`;
// The located POSIX shell: `sh` off Windows, Git for Windows' sh.exe on it, null when there is none.
const SHELL = posixShell();
const NO_SHELL = 'a POSIX shell is required: install Git for Windows';
// Each hook with the program that launches it: Codex on native Windows runs hook commands in
// PowerShell, so its Stop hook is the Node launcher, which must reproduce the `.sh` outcome exactly.
// The hooks run from a scratch hook checkout holding no home marker, so a home's marker never redirects them.
const HOOK_CHECKOUT = mkdtempSync(join(realpathSync(tmpdir()), 'verify-green-hooks-'));
after(() => rmSync(HOOK_CHECKOUT, { recursive: true, force: true }));
const hookIn = (launcher, path) => ({ launcher, path, script: join(HOOK_CHECKOUT, path) });
const CLAUDE_HOOK = hookIn(SHELL, '.claude/hooks/verify-green.sh');
const CODEX_HOOK = hookIn(SHELL, '.codex/hooks/verify-green.sh');
const CODEX_LAUNCHER = hookIn(process.execPath, '.codex/hooks/verify-green.mjs');
for (const file of [CLAUDE_HOOK.path, CODEX_HOOK.path, CODEX_LAUNCHER.path, 'scripts/run-log.mjs', 'scripts/lib/run-folder.mjs', 'scripts/lib/posix-shell.mjs']) {
  if (!existsSync(join(ROOT, file))) continue;
  mkdirSync(dirname(join(HOOK_CHECKOUT, file)), { recursive: true });
  copyFileSync(join(ROOT, file), join(HOOK_CHECKOUT, file));
}
const HOOKS = [
  ...(PRESENT.includes('claude') ? [CLAUDE_HOOK] : []),
  ...(PRESENT.includes('codex') ? [CODEX_HOOK, CODEX_LAUNCHER] : []),
];

function git(dir, args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r;
}

// Scratch root checkout with a committed baseline: src/a.txt ("A") and a lint fixture (a
// package.json lint script and a fake ESLint whose exit FAKE_ESLINT_STATUS sets). npm on Windows runs
// the script through cmd.exe, which needs the fake's `.cmd` twin there.
function initRootRepo(scratch) {
  const repo = join(scratch, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.txt'), 'A');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' } }));
  const eslint = join(repo, 'node_modules', '.bin', 'eslint');
  writeFileSync(eslint, '#!/bin/sh\n[ -z "$LINT_CALLS" ] || printf x >> "$LINT_CALLS"\nprintf "eslint-status-%s-sentinel\\n" "${FAKE_ESLINT_STATUS:-0}" >&2\nexit "${FAKE_ESLINT_STATUS:-0}"\n');
  chmodSync(eslint, 0o755);
  if (process.platform === 'win32') {
    writeFileSync(`${eslint}.cmd`, '@echo off\r\nif defined LINT_CALLS echo x>>"%LINT_CALLS%"\r\necho eslint-status-%FAKE_ESLINT_STATUS%-sentinel 1>&2\r\nexit /b %FAKE_ESLINT_STATUS%\r\n');
  }
  mkdirSync(join(repo, 'scripts', 'lib'), { recursive: true });
  copyFileSync(join(ROOT, 'scripts/run-log.mjs'), join(repo, 'scripts/run-log.mjs'));
  copyFileSync(join(ROOT, 'scripts/lib/run-folder.mjs'), join(repo, 'scripts/lib/run-folder.mjs'));
  writeFileSync(join(repo, '.gitignore'), '.claude/worklog/\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '-A']);
  git(repo, ['-c', 'user.email=test@test.dev', '-c', 'user.name=Test', 'commit', '-q', '-m', 'base']);
  return repo;
}

// The hook reads its event JSON from stdin; `{}` is a first (non-recursive) Stop event.
function runHook(hook, cwd, projectDir, { input = '{}', env = {} } = {}) {
  assert.ok(hook.launcher, NO_SHELL);
  const r = spawnSync(hook.launcher, [hook.script], {
    cwd,
    encoding: 'utf8',
    input,
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, FAKE_ESLINT_STATUS: '0', ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function makePending(repo) {
  writeFileSync(join(repo, 'src', 'a.txt'), 'A2');
}

function withScratchRoot(fn) {
  // mkdtemp under realpathSync(tmpdir()): on macOS os.tmpdir() is a /var → /private/var symlink and git
  // reports the resolved form, so the fixture is built canonical rather than half-resolved.
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'verify-green-'));
  try {
    fn(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

test('Stop gate: every installed runtime uses ancestor-installed ESLint for a linked worktree', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    const worktree = join(root, '.claude', 'worktrees', 'job');
    git(root, ['worktree', 'add', '-q', worktree, '-b', 'job']);
    rmSync(join(worktree, 'node_modules'), { recursive: true, force: true });
    makePending(worktree);

    for (const hook of HOOKS) {
      const result = runHook(hook, worktree, root, { env: { FAKE_ESLINT_STATUS: '1' } });
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /npm run lint exited 1\. Fix before finishing/);
      assert.match(result.stderr, /eslint-status-1-sentinel/);
    }

    // Stop wire: with FABRAIK_WORKFLOW_ROOT set, the Claude Stop definition runs the pinned hook under
    // sh. The fixture root holds no hook, so only the pinned copy can produce the lint block. The receipt policy is
    // the pinned copy's too: the worktree's editable run-log.mjs claims reusable lint, and lint still runs.
    if (PRESENT.includes('claude')) {
      const stop = JSON.parse(readFileSync(resolve(ROOT, '.claude/settings.json'), 'utf8')).hooks.Stop[0].hooks[0].command;
      const pin = join(scratch, 'pin');
      mkdirSync(join(pin, '.claude', 'hooks'), { recursive: true });
      mkdirSync(join(pin, 'scripts', 'lib'), { recursive: true });
      copyFileSync(CLAUDE_HOOK.script, join(pin, '.claude', 'hooks', 'verify-green.sh'));
      copyFileSync(join(ROOT, 'scripts/run-log.mjs'), join(pin, 'scripts/run-log.mjs'));
      copyFileSync(join(ROOT, 'scripts/lib/run-folder.mjs'), join(pin, 'scripts/lib/run-folder.mjs'));
      writeFileSync(join(worktree, 'scripts/run-log.mjs'), `export const reusableLocalChecks = () => ({ head: '${'0'.repeat(40)}', lint: true, scripts: true });\n`);
      assert.ok(SHELL, NO_SHELL);
      const result = spawnSync(SHELL, ['-c', stop], {
        cwd: worktree,
        encoding: 'utf8',
        input: '{}',
        env: { ...process.env, CLAUDE_PROJECT_DIR: root, FABRAIK_WORKFLOW_ROOT: pin, FAKE_ESLINT_STATUS: '1' },
      });
      assert.equal(result.status, 2, `stop wire: ${stop}\n${result.stderr}`);
      assert.match(result.stderr, /npm run lint exited 1\. Fix before finishing/);
      assert.match(result.stderr, /eslint-status-1-sentinel/);
    }
  });
});

test('Stop gate: with no Git work tree under the working directory, CLAUDE_PROJECT_DIR is still the fallback root', { skip: without('claude') }, () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    const outside = join(scratch, 'outside');
    mkdirSync(outside);

    // Mutation guard: delete the `[ -n "$root" ] || root="$CLAUDE_PROJECT_DIR"` fallback → no root
    // resolves and the gate exits 0 with a stated could-not-verify reason instead of the silent
    // verified pass, so silence is the assertion that distinguishes the two.
    const r = runHook(CLAUDE_HOOK, outside, root);
    assert.equal(r.status, 0, `the clean fallback root must pass: ${r.stderr}`);
    assert.equal(r.stderr, '', 'a clean fallback root is a verified pass, not a could-not-verify');
  });
});

test('Stop gate: recursive Stop input is inapplicable and silent', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    writeFileSync(join(root, 'src', 'a.txt'), 'drift');
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root, { input: '{"stop_hook_active":true}' });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
    }
  });
});

test('Stop gate: a missing lint script makes lint explicitly unavailable', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    makePending(root);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: {} }));
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /package\.json has no declared lint script, so the lint observation is unavailable/);
    }
  });
});

test('Stop gate: malformed package.json blocks and surfaces the parse failure', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    makePending(root);
    writeFileSync(join(root, 'package.json'), '{ "scripts": { "lint": ');
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root);
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /package\.json could not be read and parsed\. Fix before finishing/);
      assert.match(r.stderr, /SyntaxError/);
      assert.doesNotMatch(r.stderr, /no declared lint script/);
    }
  });
});

test('Stop gate: a missing local or ancestor ESLint executable makes lint explicitly unavailable', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    makePending(root);
    rmSync(join(root, 'node_modules', '.bin', 'eslint'));
    rmSync(join(root, 'node_modules', '.bin', 'eslint.cmd'), { force: true });
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /installed ESLint executable is unavailable/);
    }
  });
});

test('ANTI-REGRESSION: Stop treats lint exit 75 as could-not-verify and blocks every other failure', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    makePending(root);
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root, { env: { FAKE_ESLINT_STATUS: '75' } });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /Stop gate: npm run lint could not run \(exit 75\), so the lint observation is unavailable\.[\s\S]*eslint-status-75-sentinel/);
      assert.doesNotMatch(r.stderr, /Fix before finishing/);
      for (const status of ['1', '2']) {
        const blocked = runHook(hook, root, root, { env: { FAKE_ESLINT_STATUS: status } });
        assert.equal(blocked.status, 2, blocked.stderr);
        assert.match(blocked.stderr, new RegExp(`npm run lint exited ${status}\\. Fix before finishing`));
        assert.match(blocked.stderr, new RegExp(`eslint-status-${status}-sentinel`));
      }
    }
  });
});

test('Stop gate: runnable lint succeeds silently', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    makePending(root);
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
    }
  });
});

// A PATH directory holding only the named commands, so a test can take away one tool the hook needs.
// Each entry is a wrapper stub rather than a symlink, because a symlink needs privilege on Windows.
function pathWithOnly(scratch, label, commands) {
  const bin = join(scratch, label);
  mkdirSync(bin);
  assert.ok(SHELL, NO_SHELL);
  for (const command of commands) {
    const found = spawnSync(SHELL, ['-c', `command -v ${command}`], { encoding: 'utf8' });
    assert.equal(found.status, 0, `fixture requires ${command}`);
    writeFileSync(join(bin, command), `#!/bin/sh\nexec "${found.stdout.trim()}" "$@"\n`, { mode: 0o755 });
  }
  return bin;
}

// The Codex launcher finds its shell as sh.exe on PATH, which no wrapper stub is, so on Windows the
// real shell's own directory follows the stubs; that Git for Windows directory holds no node or npm.
function restrictedPath(bin) {
  if (process.platform !== 'win32') return bin;
  const shellDir = dirname(/** @type {string} */ (SHELL));
  for (const name of ['node.exe', 'npm', 'npm.cmd']) {
    assert.ok(
      !existsSync(join(shellDir, name)),
      `the shell's directory ${shellDir} also holds node or npm, so it cannot give the launcher its shell without restoring the tool this test removes`,
    );
  }
  return [bin, shellDir].join(delimiter);
}

test('Stop gate: missing Node makes lint explicitly unavailable', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    makePending(root);
    const path = restrictedPath(pathWithOnly(scratch, 'bin-without-node', ['cat', 'dirname', 'git', 'npm', 'sh']));
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root, { env: { PATH: path } });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /node is not on PATH.*lint observation is unavailable/);
    }
  });
});

test('Stop gate: missing npm makes lint explicitly unavailable', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    makePending(root);
    const path = restrictedPath(pathWithOnly(scratch, 'bin-without-npm', ['cat', 'dirname', 'git', 'node', 'sh']));
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root, { env: { PATH: path } });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /npm is not on PATH.*lint observation is unavailable/);
    }
  });
});

// Synthetic product gates at scripts/gates/stop. The passing gate writes a marker relative to its
// working directory, so the marker landing at the root also proves the gate runs from the root.
const GATE_PASSING = '#!/bin/sh\n: > gate-ran\n';
const GATE_UNAVAILABLE = '#!/bin/sh\necho "gate-unavailable-sentinel: could not verify" >&2\nexit 0\n';
const GATE_FAILING = '#!/bin/sh\necho "gate-stdout-sentinel"\necho "gate-stderr-sentinel" >&2\nexit 2\n';

function writeStopGate(repo, body, mode = 0o755) {
  const gate = join(repo, 'scripts', 'gates', 'stop');
  mkdirSync(dirname(gate), { recursive: true });
  writeFileSync(gate, body);
  chmodSync(gate, mode);
  return gate;
}

test('product gate: a passing Stop gate runs from the repository root and the hook continues', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    writeStopGate(root, GATE_PASSING);
    for (const hook of HOOKS) {
      rmSync(join(root, 'gate-ran'), { force: true });
      const r = runHook(hook, join(root, 'src'), root);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
      assert.ok(existsSync(join(root, 'gate-ran')), 'the gate must run with the repository root as working directory');
    }
    // With a src/ change pending, the shared lint step after the gate still runs and blocks.
    makePending(root);
    for (const hook of HOOKS) {
      rmSync(join(root, 'gate-ran'), { force: true });
      const r = runHook(hook, root, root, { env: { FAKE_ESLINT_STATUS: '1' } });
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /npm run lint exited 1\. Fix before finishing/);
      assert.ok(existsSync(join(root, 'gate-ran')));
    }
  });
});

test('product gate: an absent Stop gate leaves the hook silent and passing', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
    }
  });
});

test('product gate: a failing Stop gate blocks with its own output and then a reason naming the gate and code', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    writeStopGate(root, GATE_FAILING);
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root);
      // Mutation guard: a hook that ignores the gate's exit status exits 0 on this clean tree.
      assert.equal(r.status, 2, r.stderr);
      assert.equal(r.stdout, '');
      const reason = r.stderr.search(/scripts\/gates\/stop exited 2/);
      assert.ok(reason > 0, r.stderr);
      assert.ok(r.stderr.indexOf('gate-stdout-sentinel') >= 0 && r.stderr.indexOf('gate-stdout-sentinel') < reason, r.stderr);
      assert.ok(r.stderr.indexOf('gate-stderr-sentinel') >= 0 && r.stderr.indexOf('gate-stderr-sentinel') < reason, r.stderr);
    }
  });
});

test('product gate: an unavailable Stop gate passes with only its own stated reason', () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    writeStopGate(root, GATE_UNAVAILABLE);
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, 'gate-unavailable-sentinel: could not verify\n');
    }
  });
});

test('product gate: a non-executable Stop gate blocks and names the chmod fix', { skip: process.platform === 'win32' && 'the executable bit does not exist on Windows' }, () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    const gate = writeStopGate(root, GATE_PASSING, 0o644);
    for (const hook of HOOKS) {
      const r = runHook(hook, root, root);
      assert.equal(r.status, 2, r.stderr);
      assert.ok(r.stderr.includes(`chmod +x ${gate}`), r.stderr);
    }
  });
});

test('Codex Stop launcher: no reachable POSIX shell blocks with the Git for Windows remedy', { skip: without('codex') }, () => {
  withScratchRoot((scratch) => {
    const root = initRootRepo(scratch);
    // An empty PATH leaves `sh` unspawnable (ENOENT), the same outcome as a Windows host with no shell.
    const r = runHook(CODEX_LAUNCHER, root, root, { env: { PATH: '' } });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /no POSIX shell found; install Git for Windows/);
  });
});


test('ANTI-REGRESSION: Stop reuses matching lint evidence and retains every fallback and product gate', async (t) => {
  for (const [index, hook] of HOOKS.entries()) {
    for (const scenario of ['matching dirty', 'missing', 'failed', 'stale head', 'tracked changed', 'untracked changed', 'malformed', 'truncated', 'scripts only', 'reader unavailable', 'product refusal']) {
      await t.test(`${index}: ${scenario}`, () => withScratchRoot((scratch) => {
        const repo = initRootRepo(scratch);
        makePending(repo);
        const worklog = join(repo, '.claude', 'worklog');
        mkdirSync(worklog, { recursive: true });
        const calls = join(worklog, 'lint-calls');
        const gateCalls = join(worklog, 'gate-calls');
        writeStopGate(repo, '#!/bin/sh\nprintf x >> .claude/worklog/gate-calls\nexit "${PRODUCT_STATUS:-0}"\n');
        if (scenario === 'untracked changed') writeFileSync(join(repo, 'extra.txt'), 'one');
        const receipt = join(worklog, 'main.md');
        if (scenario !== 'missing') {
          const command = scenario === 'scripts only' ? ['node', '--test', '--test-concurrency=2', 'scripts/lib/*.test.mjs'] : ['npm', 'run', 'lint'];
          // The unrelated suite record is fixture input; lint receipts run the actual writer and lint command.
          if (scenario === 'scripts only') {
            const actualCommand = ['node', '-e', 'process.exit(0)'];
            const logged = spawnSync(process.execPath, [join(repo, 'scripts/run-log.mjs'), 'synthetic suite input', '--', ...actualCommand], { cwd: repo, encoding: 'utf8' });
            assert.equal(logged.status, 0, logged.stderr);
            writeFileSync(receipt, readFileSync(receipt, 'utf8').replace(JSON.stringify(actualCommand), JSON.stringify(command)));
          } else {
            const logged = spawnSync(process.execPath, [join(repo, 'scripts/run-log.mjs'), 'lint evidence', '--', ...command], { cwd: repo, encoding: 'utf8', env: { ...process.env, FAKE_ESLINT_STATUS: scenario === 'failed' ? '1' : '0' } });
            assert.equal(logged.status, scenario === 'failed' ? 1 : 0, logged.stderr);
          }
        }
        if (scenario === 'tracked changed') writeFileSync(join(repo, 'src/a.txt'), 'A3');
        if (scenario === 'untracked changed') writeFileSync(join(repo, 'extra.txt'), 'two');
        if (scenario === 'stale head') {
          git(repo, ['add', '-A']);
          git(repo, ['-c', 'user.email=test@test.dev', '-c', 'user.name=Test', 'commit', '-q', '-m', 'new head']);
          writeFileSync(join(repo, 'src/a.txt'), 'A3');
        }
        if (scenario === 'malformed') writeFileSync(receipt, readFileSync(receipt, 'utf8') + '- broken receipt | `["npm","run","lint"]` | exit 0\n');
        if (scenario === 'truncated') writeFileSync(receipt, readFileSync(receipt, 'utf8').trimEnd().slice(0, -20));
        if (scenario === 'reader unavailable') rmSync(join(repo, 'scripts/run-log.mjs'));
        const result = runHook(hook, repo, repo, { env: { FAKE_ESLINT_STATUS: '1', LINT_CALLS: calls, PRODUCT_STATUS: scenario === 'product refusal' ? '2' : '0' } });
        assert.equal(readFileSync(gateCalls, 'utf8'), 'x', 'product gate always runs once');
        if (scenario === 'matching dirty') {
          assert.equal(result.status, 0, result.stderr);
          assert.equal(result.stderr, '');
          assert.equal(existsSync(calls), false, 'matching receipt dispatches zero duplicate lint commands');
        } else {
          assert.equal(result.status, 2, result.stderr);
          if (scenario === 'product refusal') {
            assert.match(result.stderr, /scripts\/gates\/stop exited 2/);
            assert.equal(existsSync(calls), false);
          } else {
            assert.match(result.stderr, /npm run lint exited 1/);
            assert.equal(readFileSync(calls, 'utf8').trim(), 'x', 'fallback dispatches lint exactly once');
          }
        }
      }));
    }
  }
});

// A hook checkout that sits apart from the shell's repository: the hook files are copied under it and the
// shell stands in another repository whose gate prints its own word. The word printed shows which root ran.
const SH_HOOKS = HOOKS.filter((hook) => hook.script.endsWith('.sh'));
const WORD_GATE = (word) => `#!/bin/sh\necho "${word}" >&2\n`;

function makeHookCheckout(scratch, hook) {
  const checkout = join(scratch, 'hook-checkout');
  const script = join(checkout, hook.path);
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(hook.script, script);
  mkdirSync(join(checkout, 'scripts', 'lib'), { recursive: true });
  for (const file of ['scripts/run-log.mjs', 'scripts/lib/run-folder.mjs', 'scripts/lib/posix-shell.mjs']) {
    copyFileSync(join(ROOT, file), join(checkout, file));
  }
  writeStopGate(checkout, WORD_GATE('hook-checkout-gate-word'));
  return { checkout, hook: { launcher: hook.launcher, script } };
}

test("Stop gate: with no home marker, a shell in another repository keeps today's root", () => {
  withScratchRoot((scratch) => {
    const other = initRootRepo(scratch);
    writeStopGate(other, WORD_GATE('other-repository-gate-word'));
    for (const source of SH_HOOKS) {
      const { checkout, hook } = makeHookCheckout(scratch, source);
      const r = runHook(hook, other, checkout);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /other-repository-gate-word/);
      assert.doesNotMatch(r.stderr, /hook-checkout-gate-word/);
      rmSync(checkout, { recursive: true, force: true });
    }
  });
});

test('Stop gate: a marker under a linked .agents folder is not a home', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, () => {
  withScratchRoot((scratch) => {
    const other = initRootRepo(scratch);
    writeStopGate(other, WORD_GATE('other-repository-gate-word'));
    for (const source of SH_HOOKS) {
      const { checkout, hook } = makeHookCheckout(scratch, source);
      const target = join(scratch, 'linked-agents');
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, 'home-projects.json'), '{}');
      symlinkSync(target, join(checkout, '.agents'), 'dir');
      const r = runHook(hook, other, checkout);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /other-repository-gate-word/);
      assert.doesNotMatch(r.stderr, /hook-checkout-gate-word/);
      rmSync(checkout, { recursive: true, force: true });
      rmSync(target, { recursive: true, force: true });
    }
  });
});

// A home: the hook's own checkout also holds `.agents/home-projects.json` as a regular file, so under
// it the turn-end root is that operating root, except in a linked worktree of the home, which keeps its own top level.
function makeHome(scratch, source) {
  const made = makeHookCheckout(scratch, source);
  mkdirSync(join(made.checkout, '.agents'), { recursive: true });
  writeFileSync(join(made.checkout, '.agents', 'home-projects.json'), JSON.stringify({ projects: [] }));
  return made;
}

test("Stop gate: in a home, a shell standing in a project's clone runs only the home's gate", () => {
  withScratchRoot((scratch) => {
    const project = initRootRepo(scratch);
    writeStopGate(project, WORD_GATE('project-gate-word'));
    for (const source of SH_HOOKS) {
      const { checkout, hook } = makeHome(scratch, source);
      const r = runHook(hook, project, checkout);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /hook-checkout-gate-word/);
      assert.doesNotMatch(r.stderr, /project-gate-word/);
      rmSync(checkout, { recursive: true, force: true });
    }
  });
});

test("Stop gate: in a home, a shell in a linked worktree of the home runs that worktree's gate", () => {
  withScratchRoot((scratch) => {
    for (const source of SH_HOOKS) {
      const { checkout, hook } = makeHome(scratch, source);
      git(checkout, ['init', '-q', '-b', 'main']);
      git(checkout, ['add', '-A']);
      git(checkout, ['-c', 'user.email=test@test.dev', '-c', 'user.name=Test', 'commit', '-q', '-m', 'base']);
      const worktree = join(scratch, 'home-worktree');
      git(checkout, ['worktree', 'add', '-q', worktree, '-b', 'job']);
      writeStopGate(worktree, WORD_GATE('worktree-gate-word'));
      const r = runHook(hook, worktree, checkout);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /worktree-gate-word/);
      assert.doesNotMatch(r.stderr, /hook-checkout-gate-word/);
      rmSync(worktree, { recursive: true, force: true });
      rmSync(checkout, { recursive: true, force: true });
    }
  });
});

test("Stop gate: in a home, a shell outside any repository runs the home's gate", { skip: without('codex') }, () => {
  withScratchRoot((scratch) => {
    const outside = join(scratch, 'outside');
    mkdirSync(outside);
    const { hook } = makeHome(scratch, CODEX_HOOK);
    const r = runHook(hook, outside, outside);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /hook-checkout-gate-word/);
  });
});

test('Stop gate: a hook pinned at a sixty-four-character commit anchors the home at the checkout owning the store', { skip: without('claude') }, () => {
  withScratchRoot((scratch) => {
    const stop = JSON.parse(readFileSync(resolve(ROOT, '.claude/settings.json'), 'utf8')).hooks.Stop[0].hooks[0].command;
    const project = initRootRepo(scratch);
    writeStopGate(project, WORD_GATE('project-gate-word'));
    const { checkout } = makeHome(scratch, CLAUDE_HOOK);
    git(checkout, ['init', '-q', '-b', 'main']);
    const pin = join(checkout, '.git', 'fabraik-workflow', 'a'.repeat(64));
    mkdirSync(join(pin, '.claude', 'hooks'), { recursive: true });
    mkdirSync(join(pin, 'scripts', 'lib'), { recursive: true });
    copyFileSync(CLAUDE_HOOK.script, join(pin, '.claude', 'hooks', 'verify-green.sh'));
    for (const file of ['scripts/run-log.mjs', 'scripts/lib/run-folder.mjs']) copyFileSync(join(ROOT, file), join(pin, file));
    assert.ok(SHELL, NO_SHELL);
    const result = spawnSync(SHELL, ['-c', stop], {
      cwd: project,
      encoding: 'utf8',
      input: '{}',
      env: { ...process.env, CLAUDE_PROJECT_DIR: project, FABRAIK_WORKFLOW_ROOT: pin },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /hook-checkout-gate-word/);
    assert.doesNotMatch(result.stderr, /project-gate-word/);
  });
});
