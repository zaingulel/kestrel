// settings-policy.test.mjs — the agent-shell permission policy in .claude/settings.json.
//
// The hook set covers the guards, owner menu and nonblocking dispatch recorder, each run from the
// job's workflow pin when FABRAIK_WORKFLOW_ROOT is set. A widening lands red here instead of
// green (security review on #1122).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { posixShell } from './posix-shell.mjs';
import { presentRuntimes } from './runtimes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PRESENT = presentRuntimes(ROOT);
const without = (runtime) => !PRESENT.includes(runtime) && `the settings file names no ${runtime} runtime`;
const readJson = (path) => JSON.parse(readFileSync(resolve(ROOT, path), 'utf8'));
const RECORDER_COMMAND = 'node "${FABRAIK_WORKFLOW_ROOT:-$CLAUDE_PROJECT_DIR}/.claude/hooks/record-factory-dispatch.mjs"';

test('the Claude hook set includes only the approved guards, menu and dispatch recorder', { skip: without('claude') }, () => {
  const settings = readJson('.claude/settings.json');
  const commands = (event, matcher) => (settings.hooks[event] ?? [])
    .filter((h) => (matcher === undefined ? h.matcher === undefined : h.matcher === matcher))
    .flatMap((h) => h.hooks.map((hook) => hook.command));
  // A blocking hook whose pinned file cannot run exits 2, so a pinned job never falls open.
  assert.deepEqual(commands('PreToolUse', 'Bash'), [
    'node "${FABRAIK_WORKFLOW_ROOT:-$CLAUDE_PROJECT_DIR}/.claude/hooks/block-unsafe-git.mjs" || { s=$?; [ -z "$FABRAIK_WORKFLOW_ROOT" ] || exit 2; exit $s; }',
    'node "${FABRAIK_WORKFLOW_ROOT:-$CLAUDE_PROJECT_DIR}/.claude/hooks/filter-test-output.mjs" || { s=$?; [ -z "$FABRAIK_WORKFLOW_ROOT" ] || exit 2; exit $s; }',
  ]);
  assert.deepEqual(commands('PreToolUse', 'Agent'), [
    'node "${FABRAIK_WORKFLOW_ROOT:-$CLAUDE_PROJECT_DIR}/.claude/hooks/check-builder-handoff.mjs" || { s=$?; [ -z "$FABRAIK_WORKFLOW_ROOT" ] || exit 2; exit $s; }',
  ]);
  assert.deepEqual(commands('PreToolUse', '^(Agent|SendMessage)$'), [RECORDER_COMMAND]);
  assert.deepEqual(commands('Stop'), ['sh "${FABRAIK_WORKFLOW_ROOT:-$CLAUDE_PROJECT_DIR}/.claude/hooks/verify-green.sh"']);
  // The menu hook waits for the owner's answer, so its timeout outlasts Claude Code's 600-second default.
  assert.deepEqual(settings.hooks.PermissionRequest, [{
    hooks: [{ type: 'command', command: 'node "${FABRAIK_WORKFLOW_ROOT:-$CLAUDE_PROJECT_DIR}/.claude/hooks/owner-menu.mjs" || { s=$?; [ -z "$FABRAIK_WORKFLOW_ROOT" ] || exit 2; exit $s; }', timeout: 86400 }],
  }]);
  assert.deepEqual(commands('PostToolUse', 'AskUserQuestion|ExitPlanMode'), ['node "${FABRAIK_WORKFLOW_ROOT:-$CLAUDE_PROJECT_DIR}/.claude/hooks/owner-menu.mjs"']);
  assert.deepEqual(commands('PostToolUse', 'Agent'), [RECORDER_COMMAND]);
  assert.deepEqual(settings.hooks.PreToolUse.map((entry) => entry.matcher), ['Bash', 'Agent', '^(Agent|SendMessage)$']);
  assert.deepEqual(settings.hooks.PostToolUse.map((entry) => entry.matcher), ['AskUserQuestion|ExitPlanMode', 'Agent']);
  assert.deepEqual(Object.keys(settings.hooks).sort(), ['PermissionRequest', 'PostToolUse', 'PreToolUse', 'Stop']);
});

function git(dir, args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
}

// Writes one stub per hook file under <dir>/.claude/hooks, each in its hook's own language, printing
// `marker` (when given) and exiting `status`.
function writeHookStubs(dir, files, { marker = '', status }) {
  mkdirSync(join(dir, '.claude', 'hooks'), { recursive: true });
  for (const file of files) {
    const body = file.endsWith('.sh')
      ? `${marker ? `echo ${marker}\n` : ''}exit ${status}\n`
      : `${marker ? `console.log('${marker}');\n` : ''}process.exit(${status});\n`;
    writeFileSync(join(dir, '.claude', 'hooks', file), body);
  }
}

test("ANTI-REGRESSION: a pinned job's hooks ignore an updated main", { skip: without('claude') }, () => {
  const shell = posixShell();
  assert.ok(shell, 'a POSIX shell is required: install Git for Windows');
  const settings = readJson('.claude/settings.json');
  // The dispatch recorder observes only. The other PreToolUse and PermissionRequest hooks may block the call.
  const definitions = Object.entries(settings.hooks).flatMap(([event, entries]) => entries
    .flatMap((entry) => entry.hooks)
    .map((hook) => {
      const file = /\/\.claude\/hooks\/([\w.-]+)"/.exec(hook.command)?.[1];
      assert.ok(file, `no hook file in ${hook.command}`);
      const blocking = ['PreToolUse', 'PermissionRequest'].includes(event) && hook.command !== RECORDER_COMMAND;
      return { command: hook.command, file, blocking };
    }));
  const files = [...new Set(definitions.map((d) => d.file))];
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'pinned-hooks-'));
  try {
    // The root checkout's main has moved on: its guard prints v2 and blocks. The job's pin is a plain
    // copied directory, not a checkout, whose stubs pass.
    const root = join(scratch, 'root');
    mkdirSync(root);
    writeFileSync(join(root, 'README'), 'base\n');
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['add', '-A']);
    git(root, ['-c', 'user.email=test@test.dev', '-c', 'user.name=Test', 'commit', '-q', '-m', 'base']);
    const worktree = join(root, '.claude', 'worktrees', 'job');
    git(root, ['worktree', 'add', '-q', worktree, '-b', 'job']);
    writeHookStubs(root, files, { marker: 'v2', status: 2 });
    const pin = join(scratch, 'pin');
    writeHookStubs(pin, files, { status: 0 });

    const run = (command, pinned) => {
      // The runner's own pin, if any, must not leak into the unset cases.
      const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'FABRAIK_WORKFLOW_ROOT'));
      const env = { ...inherited, CLAUDE_PROJECT_DIR: root, ...(pinned ? { FABRAIK_WORKFLOW_ROOT: pin } : {}) };
      return spawnSync(shell, ['-c', command], { cwd: worktree, encoding: 'utf8', input: '{}', env });
    };

    for (const { command } of definitions) {
      const pinned = run(command, true);
      assert.equal(pinned.status, 0, `pinned: ${command}\n${pinned.stderr}`);
      assert.doesNotMatch(pinned.stdout, /v2/, `pinned: ${command} ran the root checkout's file`);
      const unset = run(command, false);
      assert.equal(unset.status, 2, `unset: ${command}\n${unset.stderr}`);
      assert.match(unset.stdout, /v2/, `unset: ${command} did not run the root checkout's file`);
    }

    const blocking = definitions.filter((d) => d.blocking);
    assert.deepEqual(blocking.map((d) => d.file), ['block-unsafe-git.mjs', 'filter-test-output.mjs', 'check-builder-handoff.mjs', 'owner-menu.mjs']);
    for (const file of files) rmSync(join(pin, '.claude', 'hooks', file));
    for (const { command } of blocking) {
      const r = run(command, true);
      assert.equal(r.status, 2, `pin stub absent: ${command}\n${r.stderr}`);
    }
    for (const file of files) rmSync(join(root, '.claude', 'hooks', file));
    for (const { command } of blocking) {
      const r = run(command, false);
      assert.equal(r.status, 1, `unset, root guard absent: ${command}\n${r.stderr}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('the Codex hook set is exact and cannot be widened or deleted silently', { skip: without('codex') }, () => {
  const HANDOFF_HOOK = {
    type: 'command',
    command: 'node "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.codex/hooks/check-builder-handoff.mjs"',
    commandWindows: '$r = Split-Path -Parent (git rev-parse --path-format=absolute --git-common-dir); if (-not $r) { $r = \'.\' }; $h = "$r/.codex/hooks/check-builder-handoff.mjs"; $LASTEXITCODE = 1; node $h; exit $LASTEXITCODE',
  };
  assert.deepEqual(readJson('.codex/hooks.json'), {
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash',
          hooks: [{
            type: 'command',
            command: 'node "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.codex/hooks/block-unsafe-git.mjs"',
            commandWindows: '$r = Split-Path -Parent (git rev-parse --path-format=absolute --git-common-dir); if (-not $r) { $r = \'.\' }; $h = "$r/.codex/hooks/block-unsafe-git.mjs"; $LASTEXITCODE = 1; node $h; exit $LASTEXITCODE',
          }],
        },
        { hooks: [HANDOFF_HOOK] },
        {
          matcher: '^request_user_input$',
          hooks: [{
            type: 'command',
            command: 'node "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.codex/hooks/owner-menu.mjs"',
            commandWindows: '$r = Split-Path -Parent (git rev-parse --path-format=absolute --git-common-dir); if (-not $r) { $r = \'.\' }; $h = "$r/.codex/hooks/owner-menu.mjs"; $LASTEXITCODE = 1; node $h; exit $LASTEXITCODE',
            timeout: 86400,
          }],
        },
      ],
      // The dispatch recorder observes a send Codex already accepted, on the three tools that hand a child its assignment.
      PostToolUse: [{
        matcher: '^(collaborationspawn_agent|collaborationfollowup_task|collaborationsend_message)$',
        hooks: [{
          type: 'command',
          command: 'node "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.codex/hooks/record-factory-dispatch.mjs"',
          commandWindows: '$r = Split-Path -Parent (git rev-parse --path-format=absolute --git-common-dir); if (-not $r) { $r = \'.\' }; $h = "$r/.codex/hooks/record-factory-dispatch.mjs"; $LASTEXITCODE = 1; node $h; exit $LASTEXITCODE',
        }],
      }],
      SubagentStart: [{ hooks: [{ ...HANDOFF_HOOK, additionalContextLimit: 0 }] }],
      Stop: [{
        hooks: [{
          type: 'command',
          command: 'sh "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.codex/hooks/verify-green.sh"',
          commandWindows: '$r = Split-Path -Parent (git rev-parse --path-format=absolute --git-common-dir); if (-not $r) { $r = \'.\' }; $h = "$r/.codex/hooks/verify-green.mjs"; $LASTEXITCODE = 1; node $h; exit $LASTEXITCODE',
        }],
      }],
    },
  });
});
