#!/usr/bin/env node
// closeout-cleanup.mjs — after a job's merge, stops processes still running from the job's run folders and removes the
// job's containers, run folders, named scratch, worktree, the empty folder Codex made around the worktree and the
// branch, each only when every check passes; with --check, reads whether anything uses a path and removes nothing;
// with --retry, retries each open Cleanup pending record that --record wrote. Run the verifier checkout's copy, never
// the job worktree's:
//   node scripts/closeout-cleanup.mjs <issue> [--pr <canonical HTTPS GitHub PR URL>] [--scratch <absolute path>]... [--regenerated <worktree-relative path>]... [--outer-folder <absolute path>] [--record <absolute file>] | --retry
//   node scripts/closeout-cleanup.mjs --check <absolute path> [--check <absolute path>]...
// The worktree is the one git registers for job/<issue>. `--regenerated` names an ignored directory in it that a
// command regenerates, such as node_modules. Prints one line per target removed, retained with its reason, or
// absent, then a summary line; --check prints one line per path, unused, in use, unverifiable or absent; --retry
// prints the deferred cleanup list, each new hold and each resolved record, then a summary line. Exit 0 when it
// removed something and retained nothing (--check: every path unused or absent; --retry: the list and every retry
// complete); 3 when there was nothing to do; 4 when it retained something (--check: any path in use or
// unverifiable; --retry: the list or a retry incomplete); 1 when git is unavailable or the worktree list or the
// branch could not be read, having done nothing; 2 on a bad argument, before any external call.

import { lstatSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as boardConfig from './lib/board-config.mjs';
import { readDeferredCleanup, retryDeferredCleanup } from './lib/cleanup-retry.mjs';
import { checkPaths, cleanupJob, cleanupRecord, jobSeams, parseCleanupArgs, runCommand } from './lib/closeout-cleanup.mjs';
import { ghStart } from './lib/gh-exec.mjs';

const USAGE =
  'usage: node scripts/closeout-cleanup.mjs <issue> [--pr <canonical HTTPS GitHub PR URL>] [--scratch <absolute path>]... [--regenerated <worktree-relative path>]... [--outer-folder <absolute path>] [--record <absolute file>] | --retry';
const CHECK_USAGE = 'usage: node scripts/closeout-cleanup.mjs --check <absolute path> [--check <absolute path>]...';

async function retry(output) {
  const list = await readDeferredCleanup(boardConfig, ghStart);
  const outcome = await retryDeferredCleanup(list, { repository: `${boardConfig.BOARD_OWNER}/${boardConfig.BOARD_REPOSITORY}` });
  for (const line of [...list.lines, ...outcome.lines]) output.log(line);
  return list.incomplete || outcome.incomplete ? 4 : 0;
}

/** @returns {number | Promise<number>} */
export function main(args = process.argv.slice(2), dependencies = {}) {
  const output = dependencies.output ?? console;
  if (args.length === 1 && args[0] === '--retry') return retry(output);
  const request = parseCleanupArgs(args);
  if (request.error) {
    output.error(`closeout-cleanup: ${request.error}`);
    output.error(args.includes('--check') ? CHECK_USAGE : USAGE);
    return 2;
  }
  const run = dependencies.run ?? runCommand;
  const platform = dependencies.platform ?? process.platform;
  const pid = dependencies.pid ?? process.pid;
  const home = dependencies.home ?? homedir();
  let result;
  if (request.check) {
    result = checkPaths(request.check, { run, platform, pid, home });
  } else {
    if (request.record && lstatSync(request.record, { throwIfNoEntry: false })) {
      output.error(`closeout-cleanup: --record file already exists: ${request.record}`);
      return 2;
    }
    const seams = jobSeams({ ...dependencies, run, platform, pid, home });
    if (!seams) {
      output.error('closeout-cleanup: git is not available');
      return 1;
    }
    result = cleanupJob(request, seams);
    if (request.record && result.exitCode === 4 && result.repository) {
      const { text, unreadable } = cleanupRecord(request, result);
      for (const entry of unreadable) output.error(`closeout-cleanup: the record marks unreadable ${entry}`);
      try {
        writeFileSync(request.record, text, { flag: 'wx' });
      } catch (error) {
        output.error(`closeout-cleanup: could not write the record ${request.record}: ${/** @type {NodeJS.ErrnoException} */ (error).code}`);
      }
    }
  }
  for (const line of result.lines) {
    if (result.exitCode === 1) output.error(line);
    else output.log(line);
  }
  return result.exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
