// Resume's fixed opening steps as one command: the fetch, the local inventory, the check that this is the
// main checkout on main, clean and at the fetched commit, then the board intake, the open pull request list
// and the deferred cleanup list together, a recheck of the checkout, the retry of each open cleanup record, and
// one document on stdout. Apart from that retry it gathers evidence and acts on none of it. Anything else stops
// it with its own exit code and one stderr line naming the step, and a stop prints nothing on stdout, so no
// partial document exists that could read as complete; an incomplete cleanup list or retry is no stop, and its
// own exit code says so. Apart from the fetch and the retry it only reads, locally and through gh, and it writes
// only inside the folder it is given.
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as boardConfig from './board-config.mjs';
import { INTAKE_EXIT } from './board.mjs';
import { readDeferredCleanup, retryDeferredCleanup } from './cleanup-retry.mjs';
import { ghStart } from './gh-exec.mjs';
import { gitExecutable } from './posix-shell.mjs';

export const RESUME_START_EXIT = Object.freeze({
  ordinary: 0,
  refused: 1,
  drift: 3,
  cleanupIncomplete: 4,
  driftAndCleanupIncomplete: 5,
  fetch: 10,
  inventory: 11,
  linkedWorktree: 12,
  offMain: 13,
  notAtTarget: 14,
  changed: 15,
  intake: 16,
  pullRequests: 17,
  recheck: 18,
  save: 19,
});

const USAGE = 'usage: node scripts/resume-start.mjs <folder> > <folder>/resume-start.txt';

export const RESUME_START_HELP = `${USAGE}
       node scripts/resume-start.mjs --help

Runs resume's opening steps from the main checkout: the fetch, the local inventory, the board intake into
<folder>/intake, the open pull request list and the deferred cleanup list, then the retry of each open cleanup
record. It saves the intake summary as <folder>/board-intake.txt and prints one document on stdout, with the
document's line count on stderr.

Exit 0: the main checkout is on main, clean and at the fetched commit, and the intake, cleanup list and retry are complete.
Exit 3: the same, and the intake reports drift.
Exit 4: as exit 0, except that the cleanup list or the retry is incomplete.
Exit 5: as exit 3, except that the cleanup list or the retry is incomplete.
Exit 1: the arguments were refused.
Any other exit is a stop, named on stderr, with nothing printed on stdout and no summary saved:
  10 the fetch                    15 the main checkout has changes
  11 a local inventory read       16 the board intake failed or is incomplete
  12 run in a linked worktree     17 the open pull request read
  13 not on main                  18 the checkout moved or changed during the reads
  14 not at the fetched commit    19 the intake summary could not be saved`;

const PULL_REQUEST_READ = ['pr', 'list', '--author', '@me', '--state', 'open', '--json', 'number,title,headRefName,isDraft,url'];
const INTAKE_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

function parseArgs(args) {
  if (args.length !== 1) return { refusal: `expected one folder, got ${args.length} argument(s)` };
  const [arg] = args;
  if (arg === '--help') return { help: true };
  if (arg === '' || arg.startsWith('-')) return { refusal: `expected a folder, got ${JSON.stringify(arg)}` };
  return { folder: arg };
}

function runGit(args) {
  // By path on Windows, whose bare-name search reaches the working directory first.
  const git = gitExecutable();
  if (!git) throw new Error('no git.exe in an absolute PATH entry');
  return execFileSync(git, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// The board intake as a child process: board.mjs makes synchronous GitHub calls after its started reads,
// which must not run in this process while the pull request read is in flight. Never rejects; a child
// that did not run to an exit code has status null.
function runIntake(folder) {
  const board = fileURLToPath(new URL('../board.mjs', import.meta.url));
  return new Promise((resolve) => {
    execFile(process.execPath, [board, '--intake', folder], { encoding: 'utf8', maxBuffer: INTAKE_MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
      if (!error) resolve({ status: 0, stdout, stderr });
      else if (typeof error.code === 'number') resolve({ status: error.code, stdout, stderr });
      else resolve({ status: null, stdout, stderr: `${stderr}${error.message}\n` });
    });
  });
}

const failureText = (error) => ((typeof error.stderr === 'string' && error.stderr.trim()) || error.message).replace(/\s*\n\s*/g, ' ');
const pathCount = (status) => status.trimEnd().split('\n').length;

function readInventory(git) {
  const target = git(['rev-parse', 'refs/remotes/origin/main']).trim();
  const head = git(['rev-parse', 'HEAD']).trim();
  const branch = git(['branch', '--show-current']).trim();
  const status = git(['status', '--porcelain']);
  const worktrees = git(['worktree', 'list', '--porcelain']);
  const gitDirs = git(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']).trim().split(/\r?\n/);
  if (gitDirs.length !== 2) throw new Error('git printed no git directory and common directory pair');
  return { target, head, branch, status, worktrees, linked: gitDirs[0] !== gitDirs[1] };
}

export async function main(args = process.argv.slice(2), dependencies = {}) {
  const output = dependencies.output ?? console;
  const parsed = parseArgs(args);
  if (parsed.refusal) {
    output.error(`resume-start: ${parsed.refusal}`);
    output.error(USAGE);
    return RESUME_START_EXIT.refused;
  }
  if (parsed.help) {
    output.log(RESUME_START_HELP);
    return RESUME_START_EXIT.ordinary;
  }
  const git = dependencies.git ?? runGit;
  const config = dependencies.config ?? boardConfig;
  const cleanupRead = dependencies.cleanupRead ?? ghStart;
  const cleanupRetry = dependencies.cleanupRetry ?? ((list) => retryDeferredCleanup(list, { repository: `${config.BOARD_OWNER}/${config.BOARD_REPOSITORY}` }));
  const intakeRead = dependencies.intake ?? runIntake;
  const pullRequestRead = dependencies.pullRequests ?? (() => ghStart(PULL_REQUEST_READ));
  const writeFile = dependencies.writeFile ?? writeFileSync;
  const stop = (code, step, detail) => {
    output.error(`resume-start: stopped at ${step}: ${detail}`);
    return code;
  };

  try {
    git(['fetch', '--no-prune', 'origin', 'main']);
  } catch (error) {
    return stop(RESUME_START_EXIT.fetch, 'the fetch', failureText(error));
  }
  let inventory;
  try {
    inventory = readInventory(git);
  } catch (error) {
    return stop(RESUME_START_EXIT.inventory, 'the local inventory', failureText(error));
  }
  const { target, head, branch, status, worktrees } = inventory;
  if (inventory.linked) return stop(RESUME_START_EXIT.linkedWorktree, 'the main checkout', 'this is a linked worktree, not the main checkout');
  if (branch !== 'main') return stop(RESUME_START_EXIT.offMain, 'the main checkout', `it is on ${branch || 'no branch'}, not main`);
  if (head !== target) return stop(RESUME_START_EXIT.notAtTarget, 'the main checkout', `HEAD ${head} is not the fetched commit ${target}`);
  if (status.trim()) return stop(RESUME_START_EXIT.changed, 'the main checkout', `it has ${pathCount(status)} changed or untracked path(s)`);

  const cardFolder = join(parsed.folder, 'intake');
  const documentPath = join(parsed.folder, 'board-intake.txt');
  const [intake, pullRequests, cleanup] = await Promise.all([intakeRead(cardFolder), pullRequestRead(), readDeferredCleanup(config, cleanupRead)]);
  if (intake.status !== INTAKE_EXIT.complete && intake.status !== INTAKE_EXIT.drift) {
    if (intake.stderr.trim()) output.error(intake.stderr.trimEnd());
    return stop(RESUME_START_EXIT.intake, 'the board intake', intake.status === null ? 'it did not run to an exit code' : `exit ${intake.status}, so the read is not complete`);
  }
  let pullRequestList;
  try {
    pullRequestList = pullRequests();
    if (!Array.isArray(JSON.parse(pullRequestList))) throw new Error('gh returned no JSON list');
  } catch (error) {
    return stop(RESUME_START_EXIT.pullRequests, 'the open pull request read', failureText(error));
  }

  // The recheck comes before anything is saved or printed: evidence read from a checkout that moved or
  // changed during the reads is never handed over.
  let headNow;
  let branchNow;
  let statusNow;
  try {
    headNow = git(['rev-parse', 'HEAD']).trim();
    branchNow = git(['branch', '--show-current']).trim();
    statusNow = git(['status', '--porcelain']);
  } catch (error) {
    return stop(RESUME_START_EXIT.recheck, 'the closing recheck', failureText(error));
  }
  if (headNow !== target) return stop(RESUME_START_EXIT.recheck, 'the closing recheck', `HEAD moved to ${headNow} from the fetched commit ${target} during the reads`);
  if (branchNow !== 'main') return stop(RESUME_START_EXIT.recheck, 'the closing recheck', `the checkout left main for ${branchNow || 'no branch'} during the reads`);
  if (statusNow.trim()) return stop(RESUME_START_EXIT.recheck, 'the closing recheck', `${pathCount(statusNow)} path(s) changed during the reads`);

  try {
    writeFile(documentPath, intake.stdout);
  } catch (error) {
    return stop(RESUME_START_EXIT.save, 'saving the intake document', failureText(error));
  }
  // Only on confirmed evidence, and once nothing can stop the document: the retry removes targets.
  const retry = await cleanupRetry(cleanup);
  const cleanupIncomplete = cleanup.incomplete || retry.incomplete;

  const body = [
    `fetched commit: ${target}`,
    `branch: ${branch}`,
    `HEAD: ${head}`,
    'status: no change',
    'worktrees:',
    worktrees.trimEnd(),
    'main checkout: on main at the fetched commit, no change',
    `board intake: exit ${intake.status}, document ${documentPath}, card files ${cardFolder}`,
    intake.stderr.trimEnd(),
    'board intake summary:',
    intake.stdout.trimEnd(),
    'open pull requests:',
    pullRequestList.trimEnd(),
    ...cleanup.lines,
    ...retry.lines,
    `recheck before saving: on main at HEAD ${headNow}, no change`,
  ].filter((part) => part !== '').join('\n');
  const lineCount = body.split('\n').length + 1;
  output.log(`${body}\nresume-start: end of document, ${lineCount} line(s).`);
  output.error(`resume-start: ${lineCount} line(s) on stdout.`);
  if (intake.status === INTAKE_EXIT.drift) return cleanupIncomplete ? RESUME_START_EXIT.driftAndCleanupIncomplete : RESUME_START_EXIT.drift;
  return cleanupIncomplete ? RESUME_START_EXIT.cleanupIncomplete : RESUME_START_EXIT.ordinary;
}
