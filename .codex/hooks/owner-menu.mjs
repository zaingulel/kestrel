#!/usr/bin/env node
// The exact Codex native question hook. owner-menu.mjs owns the ask and decision contract.
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { codexQuestionGit, readCodexQuestionIdentity } from '../../scripts/lib/codex-hook-adapters.mjs';
import { ownerMenu } from '../../scripts/lib/owner-menu.mjs';

const entry = Date.now();
const env = process.env;
const operatingRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const MAX_INPUT = 1024 * 1024;

const command = (program, signal) => (args) => new Promise((done) => {
  execFile(program, args, {
    cwd: operatingRoot, env, encoding: 'utf8', maxBuffer: MAX_INPUT, timeout: 5000, killSignal: 'SIGKILL', signal,
  }, (error, stdout, stderr) => {
    done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr: stderr || (error?.message ?? '') });
  });
});

async function main() {
  if (env.FABRAIK_COORDINATED_JOB !== '1' && env.FABRAIK_COORDINATED_COORDINATOR !== '1') return;
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > MAX_INPUT) return;
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
  if (input?.hook_event_name !== 'PreToolUse' || input.tool_name !== 'request_user_input') return;
  const hc = command('hc');
  const herdrApp = command('herdr-app');
  process.stdout.on('error', () => {});
  let git;
  await ownerMenu(input, {
    env, hc, herdrApp, now: Date.now, sleep: delay, codexEntryTime: entry,
    git: (args) => (git ??= codexQuestionGit(operatingRoot, env))(args),
    identifyCodex: async (callback, { root }) => {
      if (root !== operatingRoot) return undefined;
      const signal = AbortSignal.timeout(15_000);
      return readCodexQuestionIdentity({ input: callback, env, operatingRoot, hc: command('hc', signal), herdrApp: command('herdr-app', signal) });
    },
    wakeJobQuestion: async (root, signal) => {
      const { wakeCoordinator } = await import('../../scripts/lib/coordinator.mjs');
      if (!signal.aborted) await wakeCoordinator({
        root, hc: command('hc', signal), herdrApp: command('herdr-app', signal), print: () => {}, jobQuestion: true,
      });
    },
    writeCodexDecision: (output) => new Promise((sent, failed) => {
      process.stdout.write(JSON.stringify(output) + '\n', (error) => (error ? failed(error) : sent(undefined)));
    }),
  });
}

// A refusal or unavailable identity leaves the question in its original tab.
await main().catch(() => {});
