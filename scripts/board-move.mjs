#!/usr/bin/env node
// board-move.mjs — move a GitHub Projects card (or a batch of cards) to a Status column,
// or park cards in (and release them from) the parked lane board-config.mjs names. Where
// board-config.mjs sets TRACKER = 'markdown', the card is a file: Backlog, Ready and Done rewrite
// its Status line and the other columns are checks (lib/board-markdown.mjs). Where it sets
// TRACKER = 'linear', 'jira' or 'azure', the native provider moves the card to its mapped state.
//
//   node scripts/board-move.mjs <issue#> <Status>
//   node scripts/board-move.mjs 272 Done
//   node scripts/board-move.mjs 274 "In review"
//   node scripts/board-move.mjs --top 754 Ready
//   node scripts/board-move.mjs --batch 453:Done 454:"In review"
//   node scripts/board-move.mjs --lane 12:"To Sebastiano" 13:none
//   node scripts/board-move.mjs --project <name> [--top] 754 Ready
//   node scripts/board-move.mjs --help
//
// --project <name>, on a home whose own tracker is GitHub, moves the card on the board of the home's enrolled project
// <name>, resolved from the home's `.agents/home-projects.json` (homeProject, scripts/lib/home-project.mjs); the
// parked lane is this repository's own, so --lane does not go with it.
//
// Closing an issue does NOT move its board card (the Project Status field is a
// separate operation), so #272 sat closed in Backlog after a /handoff closed it
// and stopped there. This codifies the move so the ritual can `gh issue close`
// AND move the card in one step, instead of a hand-rolled item-edit with
// manually-fetched node-ids. Fail-loud (self-improvement-loop rule): an unknown
// issue/status or any gh error exits non-zero — never a silent no-op; `ghExec`
// (scripts/lib/gh-exec.mjs) upgrades a quota-exhaustion failure to name the true
// cause + reset time instead of `gh`'s misleading rate-limit message.
//
// #461: the original 3-read resolve (project view + field-list + item-list --limit
// 200) cost a measured 308 GraphQL points PER move — a 20-move handoff exceeded the
// whole 5,000/hr budget. `moveCards` now issues two lean GraphQL queries (1 point
// each, measured) and resolves the shared Status-field id ONCE per invocation, so a
// batch move costs ~3 points per card instead of 308.

import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { isReady, moveCards, moveLanes, parseBatchArgs, placeCardAfter, wakeCoordinator } from './lib/board-move.mjs';
import { PARKED_LANE } from './lib/board-config.mjs';
import { moveLinearCards } from './lib/board-linear.mjs';
import { configuredTracker, gitRunner, moveMarkdownCards } from './lib/board-markdown.mjs';
import { ghExec } from './lib/gh-exec.mjs';
import { linearExec } from './lib/linear-api.mjs';
import { jiraExec } from './lib/jira-api.mjs';
import { azureExec } from './lib/azure-api.mjs';
import { moveJiraCards } from './lib/board-jira.mjs';
import { moveAzureCards } from './lib/board-azure.mjs';
import { workingHomeProject } from './lib/home-project.mjs';
import { JIRA_IDENTIFIER, LINEAR_IDENTIFIER, cardRef, isAzureIdentifier } from './lib/tracker.mjs';

export const BOARD_MOVE_USAGE =
  'usage: node scripts/board-move.mjs <issue#> <Status>   e.g. board-move.mjs 272 Done\n' +
  '       node scripts/board-move.mjs --top <issue#> <Status>   e.g. board-move.mjs --top 754 Ready\n' +
  '       node scripts/board-move.mjs --batch <issue#>:<Status> [...]   e.g. board-move.mjs --batch 453:Done 454:"In review"\n' +
  '       node scripts/board-move.mjs --lane <issue#>:<option|none> [...]   e.g. board-move.mjs --lane 12:none\n' +
  '       node scripts/board-move.mjs --project <name> [--top] <issue#> <Status>   from a home, on the board of the project <name> the home lists\n' +
  '       node scripts/board-move.mjs --help   prints the modes, with no board read\n' +
  '       on a Linear or Jira board <issue#> is the issue ID   e.g. board-move.mjs ENG-12 Ready\n' +
  '       on an Azure board use AB-<positive int32>   e.g. board-move.mjs AB-299 Ready';

// What `--help` prints: the usage, then each mode or argument.
export const BOARD_MOVE_HELP = [
  BOARD_MOVE_USAGE,
  '',
  '  <issue#> <Status>                 move one card; a several-word Status may be unquoted',
  '  --top <issue#> <Status>           move one card, then put it first in the board\'s order; GitHub Projects only',
  '  --batch <issue#>:<Status>...      move each card to its Status',
  '  --lane <issue#>:<option|none>...  put each card in a parked-lane option; none clears it',
  '  --help                            this text, with no board read',
].join('\n');

function usageError(output) {
  output.error(BOARD_MOVE_USAGE);
  return 2;
}

// The written / already-there report for one completed pair. A lane line names the
// field, since the option alone does not say which field moved.
function reportLine({ issueNumber, statusName, skipped, cleared, checked, movedBy }, laneField) {
  if (checked) return `board-move: ${cardRef(issueNumber)} at ${statusName} — ${movedBy ? `moved by ${movedBy}` : `branch job/${issueNumber}`}`;
  if (!laneField) {
    return skipped ? `board-move: ${cardRef(issueNumber)} already at ${statusName} — no-op` : `board-move: ${cardRef(issueNumber)} → ${statusName}`;
  }
  if (cleared) {
    return skipped ? `board-move: ${cardRef(issueNumber)} ${laneField} already clear — no-op` : `board-move: ${cardRef(issueNumber)} → ${laneField} cleared`;
  }
  return skipped
    ? `board-move: ${cardRef(issueNumber)} already at ${laneField}: ${statusName} — no-op`
    : `board-move: ${cardRef(issueNumber)} → ${laneField}: ${statusName}`;
}

// Moves on the configured tracker, on GitHub on `board` where a home names an enrolled project's. Markdown, Linear,
// Jira and Azure have no lane, so a lane given by hand is refused (on markdown with PARKED_LANE = null, moveLanes
// refuses first).
function moveAll(pairs, lane, executor, tracker, linearExecutor, jiraExecutor, azureExecutor, board) {
  const markdown = tracker === 'markdown';
  if (lane) {
    if (tracker === 'azure') throw new Error('the Azure tracker has no parked lane');
    if (tracker === 'jira') throw new Error('the Jira tracker has no parked lane');
    if (tracker === 'linear') throw new Error('the linear tracker has no parked lane');
    if (markdown && PARKED_LANE) throw new Error('the markdown tracker has no parked lane');
    return moveLanes(pairs, executor);
  }
  if (tracker === 'linear') return moveLinearCards(pairs, linearExecutor);
  if (tracker === 'jira') return moveJiraCards(pairs, jiraExecutor);
  if (tracker === 'azure') return moveAzureCards(pairs, azureExecutor);
  return markdown ? moveMarkdownCards(pairs, gitRunner(), executor) : moveCards(pairs, executor, 'Status', board);
}

// Wakes the coordinator once when a Status move to Ready is among `pairs`; a failed wake is an advisory and
// never changes the exit code.
function wakeAfterReady(pairs, lane, wake, output) {
  if (lane || !pairs.some(({ statusName, skipped }) => isReady(statusName) && !skipped)) return;
  const cause = wake();
  if (cause) output.error(`board-move: the coordinator was not woken: ${cause}`);
}

export function main(args = process.argv.slice(2), dependencies = {}) {
  const output = dependencies.output ?? console;
  const executor = dependencies.ghExec ?? ghExec;
  const linearExecutor = dependencies.linearExec ?? linearExec;
  const jiraExecutor = dependencies.jiraExec ?? jiraExec;
  const azureExecutor = dependencies.azureExec ?? azureExec;
  const wake = dependencies.wake ?? wakeCoordinator;
  // --help reads no board and prints a fixed text, so any companion argument would promise more.
  if (args.includes('--help')) {
    if (args.length > 1) return usageError(output);
    output.log(BOARD_MOVE_HELP);
    return 0;
  }
  const project = args[0] === '--project' ? args[1] : null;
  if (project !== null && (project === undefined || project === '' || project.startsWith('-'))) return usageError(output);
  const modeArgs = project === null ? args : args.slice(2);
  const lane = modeArgs[0] === '--lane';
  const top = modeArgs[0] === '--top';
  if (project !== null && lane) {
    output.error("board-move: --project does not go with --lane, since the parked lane belongs to this repository's own board");
    return 2;
  }
  let tracker;
  try {
    tracker = configuredTracker();
  } catch (err) {
    output.error(`board-move: ${/** @type {Error} */ (err).message}`);
    return 1;
  }
  if (top && tracker !== 'github') {
    output.error(`board-move: --top needs the GitHub Projects tracker; this repository's tracker is ${tracker}`);
    return 1;
  }
  if (project !== null && tracker !== 'github') {
    output.error(`board-move: --project needs the GitHub Projects tracker; this repository's tracker is ${tracker}`);
    return 1;
  }
  let pairs;
  // --project takes one card, so a --batch after it is no issue number and falls to the usage below.
  if (project === null && (args[0] === '--batch' || lane)) {
    if (args.length < 2) return usageError(output);
    try {
      pairs = parseBatchArgs(args.slice(1), lane ? /** @type {{ field: string } | null} */ (PARKED_LANE)?.field ?? 'Lane' : 'Status', tracker);
    } catch (err) {
      output.error(`board-move: ${/** @type {Error} */ (err).message}`);
      return 1;
    }
  } else {
    const [issueRaw, ...statusParts] = top ? modeArgs.slice(1) : modeArgs;
    const keyed = tracker === 'linear' || tracker === 'jira' || tracker === 'azure';
    const identifier = tracker === 'jira' ? JIRA_IDENTIFIER : LINEAR_IDENTIFIER;
    const issueNumber = keyed ? issueRaw : Number(issueRaw);
    const statusName = statusParts.join(' ').trim();
    const validIssue = tracker === 'azure' ? isAzureIdentifier(issueRaw) : keyed ? identifier.test(issueRaw) : Number.isInteger(issueNumber) && /** @type {number} */ (issueNumber) > 0;
    if (!validIssue || !statusName) return usageError(output);
    pairs = [{ issueNumber, statusName }];
  }
  let board;
  if (project !== null) {
    try {
      ({ board } = workingHomeProject(project, executor));
    } catch (err) {
      output.error(`board-move: ${/** @type {Error} */ (err).message}`);
      return 1;
    }
  }
  let completed;
  try {
    completed = moveAll(pairs, lane, executor, tracker, linearExecutor, jiraExecutor, azureExecutor, board);
  } catch (err) {
    output.error(`board-move: ${/** @type {Error} */ (err).message}`);
    // A batch that failed part-way may have committed its Ready moves, so any requested Ready pair wakes.
    wakeAfterReady(pairs, lane, wake, output);
    return 1;
  }
  for (const pair of completed) output.log(reportLine(pair, lane && /** @type {{ field: string }} */ (/** @type {{ field: string } | null} */ (PARKED_LANE)).field));
  if (top) {
    const [{ issueNumber, statusName }] = completed;
    try {
      placeCardAfter(issueNumber, null, executor, board);
    } catch (err) {
      output.error(`board-move: #${issueNumber} is at ${statusName}, but its place first in the board's order is not confirmed: ${/** @type {Error} */ (err).message}`);
      wakeAfterReady(completed, lane, wake, output);
      return 1;
    }
    output.log(`board-move: #${issueNumber} first in the board's order`);
  }
  wakeAfterReady(completed, lane, wake, output);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
