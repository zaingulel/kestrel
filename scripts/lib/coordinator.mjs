// coordinator.mjs: the tools of a project's coordinator. `openCoordinator` opens the coordinator as a Coordinator tab in the
// project's Herdr space; `listCards` lists the startable Ready cards in build order; `listUnfinished` lists the unfinished jobs
// with the verdict their card and Herdr give; `startJob` starts one card's job as a
// kept session running the resume skill, in its own tab `job N`, as the verified coordinator's own hc child, or resumes the recorded
// session of a kept job terminal whose program has gone. The coordinator reads the
// tracker through these tools, so a read GitHub refuses for quota reaches it as a line naming the reset.
// scripts/coordinator.mjs is the command. Herdr and tracker calls are injected here.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, readSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, posix as posixPath, relative, resolve, sep, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { herdrCommand, jobTerminals, interpretTerminal, isLive, LAUNCH_PROGRAM, readRecord } from './board-claim.mjs';
import { moveCards } from './board-move.mjs';
import { CONFIGURED_BOARD, fetchBoard, fetchCardDetails, isClaim, isContentUnresolved, newestClaim, normalizeItem, pickable, sortForDisplay } from './board.mjs';
import { classifyLsofStderr, parseLsof, parsePs, parseWorktreeList, pathRelation } from './closeout-cleanup.mjs';
import { gitEnvironment } from './factory-sync.mjs';
import { deliveryOriginSlug, projectKey } from './home-project.mjs';
import { ghExec } from './gh-exec.mjs';
import { checkLeadFile, lockLeadFile, openLeadFile } from './cap-lock.mjs';
import { cardIneligibility, COMMIT_TEXT, originRepository, readCoordinator, readOrigin, showFirstAmong } from './merge-evidence.mjs';
import { coordinatedWatchIsLive, defaultStateDir, platformProcessTable, SETTLE_AFTER_MS, watchRecordPath } from './merge-watch.mjs';
import { activeCodexJobQuestion } from './owner-menu.mjs';
import { insideWindowsProfile, isCanonicalLeadFolder, managedPath, readManagedRecord, readManagedRecordSnapshot, readyOnBoard } from './pre-approved-run.mjs';
import { claudeSessionOf, CODEX_MODELS, coordinatorRuntimesOf, EFFORT_LEVELS, isRecord, jobRuntimeUnder, LOCAL_HERDR_TERMINAL, MODEL_NAME, readSettingsHeader } from './runtimes.mjs';
import { cardRef } from './tracker.mjs';
import { onReviewedMain, repairWorkflowSnapshot, selectWorkflowVersion, verifyJobPin, verifyWorkflowSnapshot, workflowDrift, workflowStore } from './workflow-pin.mjs';

export { herdrCommand };

/** @typedef {import('./board-claim.mjs').HerdrCommand} HerdrCommand */

export const COORDINATOR_TAB = 'Coordinator';
const TURNED_OFF = 'HERDR_OFF';

// The coordinator runtime each Herdr foreground program name runs.
export const COORDINATOR_PROGRAMS = new Map([['claude', 'claude'], ['codex', 'codex'], ['agy', 'antigravity']]);
// The coordinator runtimes reached only at a Herdr status showing they can take a typed line.
const STATUS_GATED = new Set(['codex', 'antigravity']);

const coordinatorPrompt = (login) => `Coordinate this project from its Herdr space: read .agents/skills/resume/references/herdr-lead.md whole and follow its "Coordinator" section.\n${JSON.stringify({ login })}`;

// What starts the coordinator for `login` on `runtime` with the `model` and `effort` of `coordinator`: the `NAME=value` words of its
// environment, its program and its arguments, the prompt last.
/** @param {string} runtime @param {{ model?: string, effort?: string }} coordinator @param {string} login */
function coordinatorCommand(runtime, { model, effort }, login) {
  const prompt = coordinatorPrompt(login);
  if (runtime === 'antigravity') return { environment: [], program: 'agy', args: ['--mode', 'auto', '--model', model, '--effort', effort, '-i', prompt] };
  return runtime === 'codex'
    ? { environment: ['FABRAIK_COORDINATED_COORDINATOR=1'], program: 'codex', args: ['--no-daemon', '--enable', 'default_mode_request_user_input', '--', prompt] }
    : { environment: [`ANTHROPIC_MODEL=${model}`, `CLAUDE_CODE_EFFORT_LEVEL=${effort}`, 'FABRAIK_COORDINATED_COORDINATOR=1'],
      program: 'claude', args: ['--permission-mode', 'auto', '--', prompt] };
}

// Runs the coordinator in this terminal, as a Windows Coordinator tab does through `coordinator.mjs launch`: the prompt reaches the
// runtime as one argument, past Herdr's PowerShell wrapping. Returns the runtime's exit status; 1, printed why, where it did not
// run, and 1 where a signal ended it.
/** @param {Record<string, any>} options any because the options are the launcher's injected seams and settings, read by name. */
export function launchCoordinator({ runtime, login, model, effort, env, spawn, print }) {
  const { environment, program, args } = coordinatorCommand(runtime, { model, effort }, login);
  return runWithEnvironment({ environment, program, args, env, spawn, print, refusal: 'Coordinator not started' });
}

// Runs `program` with `args` in this terminal, the `NAME=value` words of `environment` set over `env`. Returns its exit status; 1,
// printed why under `refusal`, where it did not run, and 1 where a signal ended it.
function runWithEnvironment({ environment, program, args, env, spawn, print, refusal }) {
  const words = Object.fromEntries(environment.map((word) => {
    const at = word.indexOf('=');
    return [word.slice(0, at), word.slice(at + 1)];
  }));
  const run = spawn(program, args, { stdio: 'inherit', env: { ...env, ...words } });
  if (run.error) {
    print(`${refusal}: ${program} did not run: ${run.error.message}`);
    return 1;
  }
  return run.status ?? 1;
}

// Starts a job's program in this terminal, as a Windows job tab does through `coordinator.mjs launch-job`: the leading `NAME=value`
// words of `command` are its environment, the next word its program and the rest its arguments. Same returns as launchCoordinator.
/** @param {{ command: string[], env: NodeJS.ProcessEnv, spawn: Function, print: (line: string) => void }} options */
export function launchJob({ command, env, spawn, print }) {
  const marks = command.findIndex((word) => !ENVIRONMENT_WORD.test(word));
  return runWithEnvironment({ environment: command.slice(0, marks), program: command[marks], args: command.slice(marks + 1), env, spawn, print, refusal: 'Job not started' });
}

// The spaces `herdr-app ls` lists, or throws when it fails or lists them in a shape this does not read.
export async function listSpaces(herdrApp) {
  const listing = await herdrApp(['ls']);
  if (listing.code !== 0) throw new Error(`herdr-app ls failed: ${listing.stderr.trim() || `exit ${listing.code}`}`);
  let spaces;
  try {
    spaces = JSON.parse(listing.stdout).spaces;
  } catch {
    throw new Error('herdr-app ls printed no readable space list');
  }
  const named = (value) => typeof value?.id === 'string' && typeof value.name === 'string';
  if (!Array.isArray(spaces) || !spaces.every((entry) => named(entry) && typeof entry.folder === 'string' && (entry.machine === null || typeof entry.machine === 'string')
    && Array.isArray(entry.tabs) && entry.tabs.every(named))) {
    throw new Error('herdr-app ls printed a space list this command does not read');
  }
  return spaces;
}

const manySpaces = (here, root) => `Herdr spaces ${here.map(({ id }) => id).join(', ')} all have folder ${root}; close all but one.`;
// Herdr lists a Windows folder with forward slashes and its own drive letter case, so on win32 the folder and the root
// compare as resolved Windows paths with case folded; an empty or relative folder resolves against no directory, so it matches no root.
const sameFolder = (folder, root, platform) => (platform === 'win32' ? win32.isAbsolute(folder) && win32.resolve(folder).toLowerCase() === win32.resolve(root).toLowerCase() : folder === root);
// On Windows a launch folder must be a full path naming the root or the worktree; nothing is resolved, so a drive-less or missing folder never matches.
export const sameLaunchFolder = (folder, path, platform) => (platform === 'win32' ? typeof folder === 'string' && normalize(folder).toLowerCase() === path.toLowerCase() : folder === path);
// Whether the Windows folder `folder` is `root` or inside it, compared as resolved paths with case folded.
const insideFolder = (folder, root) => win32.isAbsolute(folder) && (win32.resolve(folder).toLowerCase() + '\\').startsWith(win32.resolve(root).toLowerCase().replace(/\\?$/, '\\'));
/** @param {any[]} spaces @param {string} root @param {string} [platform] any because each space is Herdr's parsed JSON record. */
const localProjectSpaces = (spaces, root, platform = process.platform) => spaces.filter(({ folder, machine }) => sameFolder(folder, root, platform) && machine === null);

// The one local space whose folder is the project's root: `{ space }`, `{ space: undefined }` where there is none, or `{ code }`
// after printing why the project cannot be told from its space.
async function projectSpace({ root, herdrApp, print, platform = process.platform, inventoryFailure = /** @type {string | undefined} */ (undefined) }) {
  let spaces;
  try {
    spaces = await listSpaces(herdrApp);
  } catch (error) {
    print(inventoryFailure ?? /** @type {Error} */ (error).message);
    return { code: 1 };
  }
  const here = localProjectSpaces(spaces, root, platform);
  if (here.length > 1) {
    print(manySpaces(here, root));
    return { code: 1 };
  }
  return { space: here[0] };
}

async function closeStoppedCoordinatorTab(herdrApp, id) {
  const closed = await herdrApp(['do', 'tab.close', '--id', id]);
  if (closed.code !== 0) {
    throw new Error(`herdr-app could not close the stopped ${COORDINATOR_TAB} tab ${id}: ${closed.stderr.trim() || `exit ${closed.code}`}`);
  }
}

// A last-tab close would close the space. Confirm both tab identities before rechecking and closing the original.
async function verifySoleCoordinatorReplacement({ root, herdrApp, hc, platform, spaceId, tabId, terminals, reply }) {
  let opened;
  try {
    opened = JSON.parse(reply);
  } catch {
    throw new Error('herdr-app tab.new returned no readable replacement identity');
  }
  if (opened?.space !== spaceId || typeof opened.tab !== 'string' || !opened.tab || opened.tab === tabId
    || typeof opened.terminal !== 'string' || !opened.terminal) {
    throw new Error('herdr-app tab.new returned no distinct replacement tab and terminal in the original space');
  }

  const spaces = await listSpaces(herdrApp);
  const here = localProjectSpaces(spaces, root, platform);
  if (here.length > 1) throw new Error(manySpaces(here, root));
  const [space] = here;
  if (space?.id !== spaceId || spaces.filter(({ id }) => id === spaceId).length !== 1) {
    throw new Error(`herdr-app ls no longer uniquely identifies the project space ${spaceId}`);
  }
  const coordinatorTabs = space.tabs.filter(({ name }) => name === COORDINATOR_TAB);
  const old = coordinatorTabs.find(({ id }) => id === tabId);
  const replacement = coordinatorTabs.find(({ id }) => id === opened.tab);
  const allTabs = spaces.flatMap(({ tabs }) => tabs);
  if (coordinatorTabs.length !== 2 || !old || !replacement
    || [old, replacement].some(({ id }) => allTabs.filter((tab) => tab.id === id).length !== 1)) {
    throw new Error(`herdr-app ls does not uniquely show both ${COORDINATOR_TAB} tabs ${tabId} and ${opened.tab} in space ${spaceId}`);
  }
  const addresses = coordinatorTabAddresses(old);
  if (addresses.size !== terminals.length || terminals.some(({ address }) => !addresses.has(address))) {
    throw new Error(`herdr-app ls shows different terminals in the original ${COORDINATOR_TAB} tab ${tabId}`);
  }
  const replacementAddresses = coordinatorTabAddresses(replacement);
  if (replacementAddresses.size !== 1 || !replacementAddresses.has(opened.terminal)) {
    throw new Error(`herdr-app ls does not show ${opened.terminal} as the sole terminal in the replacement tab ${opened.tab}`);
  }
  const listedAddresses = allTabs.flatMap(({ terminals }) => Array.isArray(terminals) ? terminals.map((entry) => entry?.terminal) : []);
  if ([...addresses, opened.terminal].some((address) => listedAddresses.filter((listed) => listed === address).length !== 1)) {
    throw new Error('herdr-app ls shows ambiguous original or replacement terminal addresses');
  }
  for (const address of addresses) {
    if ((await readCoordinatorTerminal(hc, address, platform)).running) {
      throw new Error(`the original ${COORDINATOR_TAB} terminal ${address} is now running`);
    }
  }
}

// Opens the coordinator in the project's space as a Coordinator tab, or in a new space named for the folder, using the installed
// runtime chosen for this open or the one saved on fetched main. The listing and the opening share `capLock`, so two opens
// cannot both create a tab. A Coordinator tab with a running or starting program is kept; one in which every terminal is positively
// stopped (finished, or a kept shell) is replaced. On `platform` win32 the tab runs `node` on this project's
// `coordinator.mjs launch`, since Herdr wraps a Windows tab's argv in single-quoted PowerShell, which can pass neither
// `/usr/bin/env` nor the prompt's double quotes; a `node` or `root` holding a single quote is refused before any call. Exit 0
// opened; 1 opening or cleanup failed; 3 the Herdr add-on is off on main; 5 a Coordinator tab with a running terminal is already open.
/** @param {{ root: string, login: string, runtimeOverride?: string, git: (args: string[]) => string, herdrApp: HerdrCommand, hc: HerdrCommand, capLock: <T>(work: () => Promise<T>) => Promise<T>, platform?: string, node?: string, print: (line: string) => void }} options */
export async function openCoordinator({ root, login, runtimeOverride, git, herdrApp, hc, capLock, platform = process.platform,
  node = process.execPath, print }) {
  const windows = platform === 'win32';
  const quoted = windows ? [node, root].find((path) => path.includes("'")) : undefined;
  if (quoted !== undefined) {
    print(`Coordinator not opened: ${quoted} holds a single quote, which a Windows Herdr tab cannot pass.`);
    return 1;
  }
  try {
    git(['fetch', '--no-prune', 'origin', 'main']);
  } catch (error) {
    const { status } = /** @type {Error & { status?: number }} */ (error);
    print(`Coordinator not opened: git fetch --no-prune origin main failed${status === undefined ? '' : ` with exit ${status}`}.`);
    return 1;
  }
  let coordinator;
  try {
    coordinator = readCoordinator({ git, herdr: true, includeInstalled: true });
  } catch (error) {
    const { message, code } = /** @type {Error & { code?: string }} */ (error);
    print(`Coordinator not opened: ${message}`);
    return code === TURNED_OFF ? 3 : 1;
  }
  const runtime = runtimeOverride ?? coordinator.runtime;
  if (!coordinatorRuntimesOf(coordinator, coordinator.installed).includes(runtime)) {
    print(`Coordinator not opened: runtime ${runtime} is not installed in the project settings on fetched main.`);
    return 1;
  }
  try {
    return await capLock(async () => {
      let found;
      try {
        found = await coordinatorTerminals({ root, herdrApp, hc, platform });
      } catch (error) {
        print(/** @type {Error} */ (error).message);
        return 1;
      }
      const { space, tab, terminals } = found;
      const soleTab = tab && space.tabs.length === 1;
      if (tab) {
        if (terminals.length === 0) {
          print(`Coordinator not opened: herdr-app ls lists the ${COORDINATOR_TAB} tab ${tab.id} with no terminal to prove stopped.`);
          return 1;
        }
        if (terminals.some(({ running }) => running)) {
          print(`The ${COORDINATOR_TAB} tab ${tab.id} is already open in space ${space.id}; use it.`);
          return 5;
        }
        if (!soleTab) await closeStoppedCoordinatorTab(herdrApp, tab.id);
      }
      const session = runtime === 'claude' ? claudeSessionOf(coordinator) : coordinator;
      const { environment, program, args } = coordinatorCommand(runtime, session, login);
      const argv = JSON.stringify(windows
        ? [node, win32.join(root, 'scripts', 'coordinator.mjs'), 'launch', '--runtime', runtime, '--login', login,
          ...(runtime === 'codex' ? [] : ['--model', session.model, '--effort', session.effort])]
        : [LAUNCH_PROGRAM, ...environment, program, ...args]);
      const spaceName = windows ? win32.basename(root) : basename(root);
      const opened = await herdrApp(space
        ? ['do', 'tab.new', '--space', space.id, '--name', COORDINATOR_TAB, '--folder', root, '--argv', argv]
        : ['do', 'space.new', '--name', spaceName, '--folder', root, '--tab', COORDINATOR_TAB, '--machine', '', '--argv', argv]);
      if (opened.code !== 0) {
        print(`Coordinator not opened: herdr-app could not open it: ${opened.stderr.trim() || `exit ${opened.code}`}`);
        return 1;
      }
      if (soleTab) {
        try {
          await verifySoleCoordinatorReplacement({ root, herdrApp, hc, platform, spaceId: space.id, tabId: tab.id, terminals, reply: opened.stdout });
          await closeStoppedCoordinatorTab(herdrApp, tab.id);
        } catch (error) {
          print(`Herdr reported that the Coordinator opened. The original tab ${tab.id} was left for cleanup: ${/** @type {Error} */ (error).message}`);
          return 1;
        }
      }
      if (tab) print(`Replaced the ${COORDINATOR_TAB} tab ${tab.id}, in which nothing ran.`);
      print(`Coordinator opened in ${space ? `space ${space.id}` : `a new space named ${spaceName}`}.`);
      return 0;
    });
  } catch (error) {
    print(`Coordinator not opened: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
}

// What the tracker tools take: the raw `gh` the reads run and where the command prints. `readBoard`, for a project a home
// coordinates, reads that project's board identity through the gated `gh`, so a quota refusal there ends the command as any
// other tracker read does; without it the tools read the configured board.
/** @typedef {{ rawGh: (args: string[]) => string, print: (line: string) => void, readBoard?: (gh: (args: string[]) => string) => import('./board.mjs').BoardIdentity }} TrackerTools */

// The exit a command takes where GitHub refused one of its tracker reads for quota.
const HELD_EXIT = 6;

// `rawGh` through `ghExec`, as `{ gh, check, ended }`. A read GitHub refuses for quota records the reset GitHub named before it
// throws, so a refusal the card detail read swallows into an unavailable entry still leaves the record, and every later read of
// the command throws before it reaches GitHub; nothing is repeated. `gh` is marked `onePagePerRequest`, so the board reader asks
// one page per call and that check runs before each page. `check` throws where a read was refused; `ended(print)` prints the
// reset and returns exit 6, or returns undefined.
/** @param {(args: string[]) => string} rawGh */
function trackerGate(rawGh) {
  /** @type {number | undefined} */
  let until;
  const check = () => {
    if (until !== undefined) throw Object.assign(new Error('GitHub refused a tracker read for quota'), { code: 'TRACKER_HELD', until });
  };
  return {
    gh: Object.assign((args) => {
      check();
      try {
        return ghExec(args, rawGh);
      } catch (error) {
        const { code, resetAt } = /** @type {Error & { code?: string, resetAt?: number }} */ (error);
        if (code === 'GH_QUOTA') until = resetAt;
        throw error;
      }
    }, { onePagePerRequest: true }),
    check,
    ended(print) {
      if (until === undefined) return undefined;
      print(`GitHub refused a coordinator tracker read for quota; repeat it after ${new Date(until).toISOString()}.`);
      return HELD_EXIT;
    },
  };
}

// The startable Ready cards, `{ number, title }` in build order: the Ready cards the coordinator's own candidate rule takes on the
// board's facts, `readyOnBoard`, that are no proposal, in the board's own order; or undefined, printed why, when the read
// holds card content that did not resolve, so what is startable is unknown. One read of `board` through the gated `gh`.
/** @param {(args: string[]) => string} gh @param {(line: string) => void} print @param {import('./board.mjs').BoardIdentity} [board] */
function startableCards(gh, print, board) {
  const rows = fetchBoard(gh, { board });
  if (rows.some(isContentUnresolved)) {
    print('The board read holds unresolved card content, so the startable Ready cards are unknown; ask again.');
    return undefined;
  }
  return sortForDisplay(pickable(rows)).map(normalizeItem).filter((card) => readyOnBoard(card) && !cardIneligibility(card))
    .map(({ number, title }) => ({ number, title }));
}

// Prints the startable Ready cards in build order, one `#N title` line each. Exit 0; 1 when they are unknown; 6 when GitHub
// refused a read for quota.
/** @param {TrackerTools} tools */
export async function listCards({ print, ...tracker }) {
  const gate = trackerGate(tracker.rawGh);
  let cards;
  try {
    cards = startableCards(gate.gh, print, tracker.readBoard?.(gate.gh));
  } catch (error) {
    const ended = gate.ended(print);
    if (ended === undefined) throw error;
    return ended;
  }
  const ended = gate.ended(print);
  if (ended !== undefined) return ended;
  if (!cards) return 1;
  if (cards.length === 0) print('There is no startable Ready card.');
  for (const { number, title } of cards) print(`${cardRef(number)} ${title}`);
  return 0;
}

// A same-process foreground only proves a tab stopped if it is a recognized interactive shell with nothing to run.
const INTERACTIVE_SHELLS = new Set(['bash', 'dash', 'fish', 'ksh', 'sh', 'zsh']);
const interactiveShellName = (program, platform = process.platform) => (platform === 'win32' ? win32 : posixPath).basename(program).replace(/^-/, '');
const isIdleInteractiveShell = (name, argv, platform = process.platform) => {
  const [program, ...options] = argv;
  const shell = interactiveShellName(program, platform);
  return INTERACTIVE_SHELLS.has(shell) && shell === name.replace(/^-/, '')
    && options.every((option) => ['-i', '-l', '-li', '--login'].includes(option));
};
// Herdr's wrapper of a Windows tab's argv; its foreground, not its argv, tells a running coordinator from its `-NoExit` shell.
const isPowerShellWrapper = ([program, noExit, command]) => win32.basename(program).toLowerCase() === 'powershell.exe' && noExit === '-NoExit'
  && command === '-Command';
// The Windows launcher puts the command verb immediately after the coordinator script.
const isLaunchCommand = (argv, verb = 'launch') => Array.isArray(argv) && typeof argv[1] === 'string' && !argv[1].startsWith('-') && win32.basename(argv[1]).toLowerCase() === 'coordinator.mjs'
  && argv[2] === verb;
/** @param {string} address @param {any} record @param {string} [platform] any because the record is Herdr's parsed JSON terminal record. */
function interpretCoordinatorTerminal(address, record, platform = process.platform) {
  if (record.state !== 'live' && record.state !== 'finished') throw new Error();
  const state = interpretTerminal(record, record.state === 'live');
  const foregroundName = record.foreground?.name;
  // A status gated coordinator whose Herdr status names another program has no readable status, as a null one has none.
  const own = COORDINATOR_PROGRAMS.get(foregroundName ?? '');
  if (record.state === 'live' && own && STATUS_GATED.has(own) && typeof record.status?.app === 'string' && record.status.app !== own) state.status = undefined;
  if (record.state === 'live') {
    if (record.pid <= 0 || record.foreground.pid <= 0 || typeof foregroundName !== 'string' || !foregroundName || !record.argv[0]
      || !record.argv.every((arg) => typeof arg === 'string')) {
      throw new Error();
    }
    const [program] = record.argv;
    if (platform === 'win32' && isPowerShellWrapper(record.argv)) {
      // Running is only Node on this project's launch command in the wrapper's foreground; another program the shell started is neither a coordinator nor a stopped tab.
      if (state.running ? foregroundName !== 'node.exe' || !isLaunchCommand(record.foreground.argv) : (foregroundName !== 'powershell.exe' || record.foreground.pid !== record.pid || record.status !== null)) throw new Error();
    } else if (!COORDINATOR_PROGRAMS.has(foregroundName) && program !== LAUNCH_PROGRAM) {
      if (!INTERACTIVE_SHELLS.has(interactiveShellName(program))) throw new Error();
      if (!state.running) {
        // Herdr keeps the launch arguments after its wrapper execs an interactive shell at the same PID.
        const argv = Object.hasOwn(record.foreground, 'argv') ? record.foreground.argv : record.argv;
        if (record.status !== null || !Array.isArray(argv) || !argv[0] || !argv.every((arg) => typeof arg === 'string')) throw new Error();
        if (!isIdleInteractiveShell(foregroundName, argv)) throw new Error();
      }
    }
  }
  const launched = platform === 'win32' && state.running && isPowerShellWrapper(record.argv) ? record.foreground.argv[record.foreground.argv.indexOf('--runtime') + 1] : undefined;
  // A live coordinator program runs even as the terminal's own process, as a directly started agy is.
  return { address, state: record.state, foregroundName, pid: record.pid, createdMs: record.created_ms,
    ...(launched && { runtime: launched }), ...state, ...(record.state === 'live' && COORDINATOR_PROGRAMS.has(foregroundName) && { running: true }) };
}

/** @param {HerdrCommand} hc @param {string} address @param {string} [platform] */
const readCoordinatorTerminal = async (hc, address, platform = process.platform) => {
  const result = await readRecord(hc, address, 'tell whether the Coordinator terminal is running',
    (record) => record.address === address
      ? { terminal: interpretCoordinatorTerminal(address, record, platform) }
      : { returnedAddress: record.address });
  if ('returnedAddress' in result) {
    const returned = result.returnedAddress;
    if (typeof returned !== 'string' || !returned) {
      throw new Error(`hc get ${address} returned a record with an unreadable terminal address`);
    }
    throw new Error(`hc get ${address} returned a record for terminal ${JSON.stringify(returned)}`);
  }
  return result.terminal;
};

function coordinatorTabAddresses(tab) {
  if (!Array.isArray(tab.terminals) || !tab.terminals.every((entry) => typeof entry?.terminal === 'string' && entry.terminal.length > 0)) {
    throw new Error(`herdr-app ls lists the ${COORDINATOR_TAB} tab ${tab.id} with terminals this command does not read`);
  }
  const addresses = new Set(tab.terminals.map(({ terminal }) => terminal));
  if (addresses.size !== tab.terminals.length) throw new Error(`herdr-app ls lists duplicate terminals in the ${COORDINATOR_TAB} tab ${tab.id}`);
  return addresses;
}

// The project space, the Coordinator tab of the coordinator's space (undefined where there is none) and the tab's terminals, each
// `{ address, state, running, foregroundName, status, pid, createdMs }` as `hc get` reads it, or throws, naming the cause, when
// either space is ambiguous, the coordinator's space holds more than one Coordinator tab, a tab or terminal identity is ambiguous,
// or a record cannot prove that the terminal is running or stopped on `platform`. The coordinator's space is the one whose
// folder is `coordinatorRoot`: the project's own unless a home coordinates the project at `root`, whose space still holds its tabs.
/** @param {{ root: string, coordinatorRoot?: string, herdrApp: HerdrCommand, hc: HerdrCommand, platform?: string }} options */
export async function coordinatorTerminals({ root, coordinatorRoot = root, herdrApp, hc, platform = process.platform }) {
  const spaces = await listSpaces(herdrApp);
  const soleSpace = (folder) => {
    const here = localProjectSpaces(spaces, folder, platform);
    if (here.length > 1) throw new Error(manySpaces(here, folder));
    return here[0];
  };
  const coordinatorSpace = soleSpace(coordinatorRoot);
  const space = coordinatorRoot === root ? coordinatorSpace : soleSpace(root);
  const tabs = coordinatorSpace?.tabs.filter(({ name }) => name === COORDINATOR_TAB) ?? [];
  if (tabs.length > 1) {
    throw new Error(`herdr-app ls lists ${tabs.length} ${COORDINATOR_TAB} tabs (${tabs.map(({ id }) => id).join(', ')}) in space ${coordinatorSpace.id}; close all but one`);
  }
  const [tab] = tabs;
  if (!tab) return { space, tab, terminals: [] };
  if (!tab.id || spaces.flatMap(({ tabs }) => tabs).filter(({ id }) => id === tab.id).length !== 1) {
    throw new Error(`herdr-app ls lists an ambiguous ${COORDINATOR_TAB} tab identity in space ${coordinatorSpace.id}`);
  }
  const terminals = [];
  for (const address of coordinatorTabAddresses(tab)) {
    terminals.push(await readCoordinatorTerminal(hc, address, platform));
  }
  return { space, tab, terminals };
}

const WAKE_LINE = 'A card moved to Ready.';
const JOB_QUESTION_WAKE = 'A job is waiting for an answer in the queue.';

// What a running terminal is: its runtime where it runs under the Windows launcher and Herdr reports its status, else the
// runtime its foreground runs, else its foreground.
const programOf = ({ runtime, status, foregroundName }) => runtime && status != null ? runtime : COORDINATOR_PROGRAMS.get(foregroundName) ?? foregroundName;

// A job question wakes the sole receptive live Coordinator. The Ready notice keeps its existing Claude preference.
// Exit 0 sent; 4 no suitable target, with the reason printed; 1 a Herdr reply could not be read or the send failed.
export async function wakeCoordinator({ root, herdrApp, hc, print, platform = process.platform, jobQuestion = false }) {
  let found;
  try {
    found = await coordinatorTerminals({ root, herdrApp, hc, platform });
  } catch (error) {
    print(`The coordinator is not woken: ${/** @type {Error} */ (error).message}`);
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? 4 : 1;
  }
  const running = found.terminals.filter(({ state, running }) => state === 'live' && running);
  const claudes = running.filter((terminal) => programOf(terminal) === 'claude');
  const gated = claudes.length === 0 ? running.find((terminal) => STATUS_GATED.has(programOf(terminal))) : undefined;
  if ((jobQuestion || gated) && running.length > 1) {
    print('The coordinator is not woken: more than one terminal is running in the Coordinator tab, so the target is ambiguous.');
    return 4;
  }

  let target = claudes.find(({ status }) => (jobQuestion ? ['idle', 'done', 'working'].includes(status) : status !== 'blocked'));
  if (gated && ['idle', 'done', 'working'].includes(gated.status)) target = gated;
  if (!target) {
    const blocked = claudes[0] ?? (gated?.status === 'blocked' ? gated : undefined);
    if (blocked) print(`The coordinator ${blocked.address} is asking the owner; it reads the board once the owner has answered.`);
    else if (gated?.status !== undefined) print(`The coordinator ${gated.address} is not woken: its status is ${JSON.stringify(gated.status)}.`);
    else if (running.length > 0) print('The coordinator is still starting; it reads the board at its start.');
    else print(`No coordinator is running Claude in ${found.tab ? `the ${COORDINATOR_TAB} tab ${found.tab.id}` : `a ${COORDINATOR_TAB} tab`}; open it with coordinator.mjs open.`);
    return 4;
  }
  const sent = await hc(['send', target.address, jobQuestion ? JOB_QUESTION_WAKE : WAKE_LINE]);
  if (sent.code !== 0) {
    print(`The coordinator is not woken: hc send ${target.address} failed: ${sent.stderr.trim() || `exit ${sent.code}`}`);
    return 1;
  }
  print(`Woke the coordinator ${target.address}.`);
  return 0;
}

// Sends the queue panel's answer `line` to the project's one receptive coordinator: the only terminal running in the
// Coordinator tab, where it is Claude Code not asking the owner or Codex or Antigravity that is idle or done, a Windows coordinator
// running under the launcher read by its runtime once Herdr reports its status. Any other tab sends nothing; an answer
// never reaches a guessed or busy terminal. The caller's `hc` runs without HC_TERMINAL_ID, so the
// line arrives bare, as the coordinator takes the panel's answer. Resolves `{ code, message }`, the message one line:
// 0 sent; 4 no receptive coordinator; 1 a Herdr reply could not be read or the send failed.
/** @param {{ root: string, herdrApp: HerdrCommand, hc: HerdrCommand, line: string, platform?: NodeJS.Platform }} options */
export async function relayToCoordinator({ root, herdrApp, hc, line, platform = process.platform }) {
  let found;
  try {
    found = await coordinatorTerminals({ root, herdrApp, hc, platform });
  } catch (error) {
    return { code: /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? 4 : 1, message: `the answer is not sent: ${/** @type {Error} */ (error).message}` };
  }
  const running = found.terminals.filter(({ state, running }) => state === 'live' && running);
  if (running.length !== 1) {
    const where = found.tab ? `the ${COORDINATOR_TAB} tab ${found.tab.id}` : `a ${COORDINATOR_TAB} tab`;
    return { code: 4, message: running.length === 0
      ? `the answer is not sent: no coordinator is running in ${where}; answer in your coordinator chat`
      : `the answer is not sent: ${running.length} terminals are running in ${where}, so the coordinator is ambiguous` };
  }
  const [target] = running;
  const program = programOf(target);
  const receptive = program === 'claude' ? target.status !== 'blocked'
    : STATUS_GATED.has(program) && ['idle', 'done'].includes(target.status);
  if (!receptive) {
    const why = program === 'claude' || STATUS_GATED.has(program) ? `its status is ${JSON.stringify(target.status ?? null)}` : 'it is still starting';
    return { code: 4, message: `the answer is not sent: the coordinator ${target.address} cannot take it now, as ${why}; answer in your coordinator chat` };
  }
  const sent = await hc(['send', target.address, line]);
  if (sent.code !== 0) return { code: 1, message: `the answer is not sent: hc send ${target.address} failed: ${sent.stderr.trim().split(/\r?\n/, 1)[0] || `exit ${sent.code}`}` };
  return { code: 0, message: `sent to the coordinator ${target.address}` };
}

// What the note forwarder reads of one job terminal: its `hc get` state, status (null where it has none or is finished),
// status time, parent and card label.
/** @typedef {{ state: string, status: string | null, statusMs: unknown, parent: unknown, card: unknown }} ForwardedJob */

// A job's state or status the coordinator hears of when the job is not its own child; `finished` stands for a finished job.
const FORWARDED_STATES = new Set(['blocked', 'done', 'error', 'finished']);
const FORWARDED_CARD = /^[1-9]\d*$/;
// Keyed on the status time as well, so a second `done` after a new turn is forwarded again.
const forwardKey = ({ state, status, statusMs }) => JSON.stringify([state, status, statusMs]);

// The lines that tell coordinator `coordinator` of each change from `before` to `after` (address -> ForwardedJob) of a job
// whose parent is another terminal: its status became blocked, done or error, or it finished. The coordinator's own children
// are skipped, since Herdr notes them to it itself. Throws, naming the address, where a line would carry a malformed card or
// address, since the line is typed into the coordinator.
/** @param {Map<string, ForwardedJob>} before @param {Map<string, ForwardedJob>} after @param {string} coordinator */
export function forwardedNotes(before, after, coordinator) {
  const lines = [];
  for (const [address, job] of after) {
    const now = job.state === 'live' ? job.status : 'finished';
    const previous = before.get(address);
    if (job.parent === coordinator || !FORWARDED_STATES.has(now ?? '') || (previous && forwardKey(previous) === forwardKey(job))) continue;
    if (!LOCAL_HERDR_TERMINAL.test(address) || typeof job.card !== 'string' || !FORWARDED_CARD.test(job.card)) {
      throw new Error(`job ${address} has a malformed card or address, so its change is not forwarded`);
    }
    lines.push(`Card ${job.card}'s job ${address}, started by an earlier coordinator, is ${now}. See: hc read ${address}`);
  }
  return lines;
}

// Every job terminal of space `space`, finished ones included, as ForwardedJob by address, or throws, naming the cause and,
// where the listing names an address twice or a record carries a state or parent Herdr cannot produce, the address.
/** @param {HerdrCommand} hc @param {string} space @returns {Promise<Map<string, ForwardedJob>>} */
async function forwardedJobs(hc, space) {
  const jobs = new Map();
  for (const { address } of await jobTerminals(hc, ['fabraik.role=job', `fabraik.space=${space}`], true)) {
    if (jobs.has(address)) throw new Error(`hc ls names job ${address} twice, so no change is forwarded`);
    const job = await readRecord(hc, address, 'tell its parent, card and status', ({ state, status, status_ms: statusMs, parent, labels }) => {
      if (typeof state !== 'string' || (status !== null && typeof status?.state !== 'string')) throw new Error();
      return { state, status: status?.state ?? null, statusMs, parent, card: labels?.['fabraik.card'] };
    });
    // Herdr documents only these two states, and every job is an hc child of a local terminal.
    if (!['live', 'finished'].includes(job.state) || typeof job.parent !== 'string' || !LOCAL_HERDR_TERMINAL.test(job.parent)) {
      throw new Error(`job ${address} has a state or parent Herdr cannot produce, so no change is forwarded`);
    }
    jobs.set(address, job);
  }
  return jobs;
}

// Forwards to coordinator `coordinator`, through `hc send`, each change forwardedNotes finds in a job of space `space` that an
// earlier coordinator started. `events` starts the `hc events` stream it is given the arguments of. Its first line is Herdr's
// subscription snapshot, which only says the subscription holds; each later line is only a cue to read the jobs again. The
// first read waits for that snapshot, so no change between them is missed, and `forward-ready` is printed after that read,
// which forwards nothing.
// Exit 0 once no job of an earlier coordinator is live; 1 where a read, a record or a send fails, or the stream ends first,
// before the snapshot included.
// A send refused with exit 9, while the coordinator asks the owner, is printed and the watch goes on.
// The part of an async iterator of lines forwardNotes uses: it reads only whether the stream has ended.
/** @typedef {{ [Symbol.asyncIterator](): { next(): Promise<{ done?: boolean }>, return?(): Promise<unknown> } }} LineStream */
/** @param {{ hc: HerdrCommand, events: (args: string[]) => LineStream, coordinator: string, space: string, print: (line: string) => void }} options */
export async function forwardNotes({ hc, events, coordinator, space, print }) {
  const stream = events(['events', '--label', 'fabraik.role=job', '--label', `fabraik.space=${space}`, '--json'])[Symbol.asyncIterator]();
  try {
    if ((await stream.next()).done) {
      print('Job notes stopped: hc events ended before Herdr subscribed.');
      return 1;
    }
    let jobs = await forwardedJobs(hc, space);
    print('forward-ready');
    for (;;) {
      if (![...jobs.values()].some(({ state, parent }) => state === 'live' && parent !== coordinator)) {
        print('No job of an earlier coordinator is running.');
        return 0;
      }
      if ((await stream.next()).done) {
        print('Job notes stopped: hc events ended while a job of an earlier coordinator is still running.');
        return 1;
      }
      const after = await forwardedJobs(hc, space);
      for (const line of forwardedNotes(jobs, after, coordinator)) {
        const sent = await hc(['send', coordinator, line]);
        if (sent.code === 9) print(`${line} (not forwarded while the coordinator asks the owner)`);
        else if (sent.code !== 0) {
          print(`Job notes stopped: hc send ${coordinator} failed: ${sent.stderr.trim() || `exit ${sent.code}`}`);
          return 1;
        }
      }
      jobs = after;
    }
  } catch (error) {
    print(`Job notes stopped: ${/** @type {Error} */ (error).message}`);
    return 1;
  } finally {
    await stream.return?.();
  }
}

const NOTES_TAB = 'job notes';
const FORWARD_READY = 'forward-ready';

// Every note forwarder terminal of space `space`, finished ones included: its address, state, parent, exit code and the tab
// its `herdr.tab` label names.
/** @param {HerdrCommand} hc @param {string} space */
async function forwarderRecords(hc, space) {
  const forwarders = [];
  for (const { address } of await jobTerminals(hc, ['fabraik.role=forwarder', `fabraik.space=${space}`], true)) {
    forwarders.push(await readRecord(hc, address, 'tell its parent, state and exit', ({ state, parent, exit_code: exit, labels }) => {
      if (typeof state !== 'string') throw new Error();
      return { address, state, parent, exit, tab: labels?.['herdr.tab'] };
    }));
  }
  return forwarders;
}

// Removes the finished forwarder terminal `address`, or throws, naming the cause.
async function removeForwarder(hc, address, print) {
  const removed = await hc(['rm', address]);
  if (removed.code !== 0) throw new Error(`hc rm ${address} failed: ${removed.stderr.trim() || `exit ${removed.code}`}`);
  print(`Removed the finished note forwarder ${address}.`);
}

// Starts forwardNotes for coordinator `parent` as its notifying hc child in tab `job notes` of the project's space, only while a
// job of space that an earlier coordinator started is live. A home coordinating the project at `root` from `coordinatorRoot` runs
// its own copy from the home, under a name carrying the project's key, so each enrolled project has its own forwarder. Finished forwarders of another coordinator are removed first.
// With no such job it removes this coordinator's finished forwarders that exited 0, then closes, by id, only the tabs the
// `herdr.tab` labels of the forwarders it removed name, so a tab it did not make keeps running.
// Exit 0 started and showing `forward-ready`, already running, or nothing to forward; 1 where `parent` is not a local Herdr
// terminal (before any change) or the sole running Claude, Codex or Antigravity Coordinator, a read or change fails, this coordinator's
// forwarder stopped with a failure (printed with its last line and kept for reading, none started), or the started watch shows
// no `forward-ready` within 50 reads 100 ms apart (left visible).
/** @param {{ root: string, coordinatorRoot?: string, herdrApp: HerdrCommand, hc: HerdrCommand, parent: string | undefined, print: (line: string) => void }} options */
export async function startForwarder({ root, coordinatorRoot = root, herdrApp, hc, parent, print }) {
  // The parent is typed into the watch's command line, so only an address Herdr gives passes.
  if (!parent || !LOCAL_HERDR_TERMINAL.test(parent)) {
    print('Job notes not started: HC_TERMINAL_ID names no coordinator terminal.');
    return 1;
  }
  const { space, code } = await projectSpace({ root, herdrApp, print });
  if (code !== undefined) return code;
  if (!space) {
    print(`No Herdr space has folder ${root}; open the coordinator first.`);
    return 1;
  }
  try {
    const { currentSpace } = await soleCoordinator({ root, coordinatorRoot, herdrApp, hc, space: space.id, parent });
    const forwarders = await forwarderRecords(hc, space.id);
    const removedTabs = new Set();
    for (const { address, state, parent: owner, tab } of forwarders) {
      if (state === 'live' || owner === parent) continue;
      await removeForwarder(hc, address, print);
      removedTabs.add(tab);
    }
    const own = forwarders.filter(({ parent: owner }) => owner === parent);
    const live = own.find(({ state }) => state === 'live');
    if (live) {
      print(`The note forwarder ${live.address} is already running.`);
      return 0;
    }
    const jobs = await forwardedJobs(hc, space.id);
    if (![...jobs.values()].some(({ state, parent: owner }) => state === 'live' && owner !== parent)) {
      for (const { address, exit, tab } of own) {
        if (exit !== 0) continue;
        await removeForwarder(hc, address, print);
        removedTabs.add(tab);
      }
      for (const { id } of currentSpace.tabs.filter(({ id: tab }) => removedTabs.has(tab))) {
        const closed = await herdrApp(['do', 'tab.close', '--id', id]);
        if (closed.code !== 0) throw new Error(`herdr-app could not close the ${NOTES_TAB} tab ${id}: ${closed.stderr.trim() || `exit ${closed.code}`}`);
      }
      print('No job of an earlier coordinator is running.');
      return 0;
    }
    const stopped = own.find(({ exit }) => exit !== 0);
    if (stopped) {
      const read = await hc(['read', stopped.address, '--lines', '5']);
      const last = read.code === 0 ? read.stdout.trim().split('\n').at(-1) : `hc read failed: ${read.stderr.trim() || `exit ${read.code}`}`;
      print(`Job notes not started: the note forwarder ${stopped.address} stopped with exit ${stopped.exit}: ${last}`);
      return 1;
    }

    const { tab, helpPane } = await openHelpTab({ root, herdrApp, space: space.id, tabs: currentSpace.tabs, tabName: NOTES_TAB });
    const name = coordinatorRoot === root ? `${parent}-notes` : `${parent}-notes-${projectKey(root)}`;
    const launched = await hc(['run', '--bg', '--parent', parent, '--name', name, '--cwd', coordinatorRoot,
      '--label', `herdr.space=${space.id}`, '--label', `herdr.tab=${tab.id}`, '--label', 'fabraik.role=forwarder', '--label', `fabraik.space=${space.id}`,
      '--json', '--', process.execPath, join(coordinatorRoot, 'scripts', 'coordinator.mjs'), 'forward-watch', '--coordinator', parent, '--space', space.id]);
    if (launched.code !== 0) throw new Error(`hc run failed: ${launched.stderr.trim() || `exit ${launched.code}`}`);
    const address = launchedAddress(launched, parent, 'hc run returned no distinct local forwarder terminal');
    if (helpPane) {
      try {
        await closeAdoptedHelpPane({ root, herdrApp, space: space.id, tab: tab.id, tabName: NOTES_TAB, helpPane, address });
      } catch (error) {
        print(`The ${NOTES_TAB} Help pane ${helpPane} was kept: ${/** @type {Error} */ (error).message}.`);
      }
    }
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (attempt > 0) await delay(100);
      const read = await hc(['read', address, '--lines', '5']);
      if (read.code === 0 && read.stdout.split('\n').some((line) => line.trim() === FORWARD_READY)) {
        print(`Started the note forwarder ${address} in tab ${NOTES_TAB}.`);
        return 0;
      }
    }
    print(`Job notes not started: the note forwarder ${address} showed no ${FORWARD_READY}; it is left in tab ${NOTES_TAB}, and hc read ${address} shows why.`);
    return 1;
  } catch (error) {
    print(`Job notes not started: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
}

// Every job terminal record of card `card` in space `space`, finished ones included: its native record and interpreted state.
async function jobRecords({ hc, space, card }) {
  const records = [];
  for (const { address, state } of await jobTerminals(hc, ['fabraik.role=job', `fabraik.space=${space}`, `fabraik.card=${card}`], true)) {
    const live = isLive(address, state);
    records.push(await readRecord(hc, address, 'tell whether it is running and its status', (native) => ({
      address, live, native, ...interpretTerminal(native, live),
    })));
  }
  return records;
}

// The diagnosis kind of a live job terminal the coordinator has stopped, from its `fabraik.stopped` label, or undefined where
// it has none or the job is `working` again.
const stoppedKind = ({ labels, status }) => (status === 'working' ? undefined : labels?.['fabraik.stopped'] || undefined);

// The cards of the job terminals, machine-wide, that take a running place: live, running a program, not `blocked` on the owner
// and not stopped (see stoppedKind). Codex reports an active native question as working; only the exact unanswered ask frees its place.
// A job just started takes a place. A terminal with no card label in its `hc get` record is named by its address.
async function placesTaken(hc, now) {
  const taken = [];
  for (const { address, state } of await jobTerminals(hc, ['fabraik.role=job'])) {
    if (!isLive(address, state)) continue;
    const { record, live } = await readRecord(hc, address, 'tell whether it is running and its status',
      (record) => ({ record, live: interpretTerminal(record, true) }));
    const { running, status, labels } = live;
    if (running && status !== 'blocked' && !stoppedKind({ labels, status }) && !codexQuestionFreesPlace(record, address, now)) {
      taken.push(labels?.['fabraik.card'] ?? address);
    }
  }
  return taken;
}

function codexQuestionFreesPlace(record, address, now) {
  const { cwd: root, labels, foreground, status, pid, created_ms: created, parent } = record;
  const card = labels?.['fabraik.card'];
  if (record.address !== address || !LOCAL_HERDR_TERMINAL.test(address) || record.state !== 'live'
      || labels?.['fabraik.role'] !== 'job' || labels?.['fabraik.runtime'] !== 'codex'
      || status?.app !== 'codex' || status.state !== 'working' || foreground?.name !== 'codex' || foreground.pid !== pid
      || typeof root !== 'string' || typeof card !== 'string') return false;
  if (!activeCodexJobQuestion({ root, address, card, pid, created, now })) return false;
  try {
    const binding = readCodexBinding({ root, address });
    return String(binding.card) === card && binding.terminalCreatedMs === created
      && binding.parentAddress === parent && binding.runStart === labels['fabraik.runstart'];
  } catch {
    return false;
  }
}

const JOB_BRANCH_REF = /^refs\/heads\/job\/([1-9]\d*)$/;
const JOB_BRANCH = /^job\/([1-9]\d*)$/;
export const FULL_COMMIT = new RegExp('^' + COMMIT_TEXT + '$');
const DRAFT_LIMIT = 100;
const DRAFT_READ = ['pr', 'list', '--state', 'open', '--draft', '--json', 'number,headRefName', '--limit', String(DRAFT_LIMIT)];
// The Status columns a job is underway in; a card in any other column is held there.
const UNDERWAY_STATUSES = ['Ready', 'In progress', 'In review', 'Awaiting push'];
// The column a Herdr job waits in only for the show-me-first marker; an unmarked card there waits on the owner.
const AWAITING_PUSH = 'Awaiting push';
// A second copy of owner-queue.mjs's, whose import graph this tool does not take on.
const CLOUD_RUNTIME = 'Claude Code cloud';
const oneLine = (text) => text.replace(/\s*[\r\n]+\s*/g, ' ').trim();

// What `work` returns, or a throw naming `what` could not be read and why.
function readOf(what, work) {
  try {
    return work();
  } catch (error) {
    throw new Error(`${what} could not be read: ${oneLine(/** @type {Error} */ (error).message)}`);
  }
}

// Registered job worktrees by card. A job branch names its card, wherever it is registered. A detached job must be in
// one of the two job layouts. Git paths and card identities must be unambiguous.
// On win32 git prints forward-slash paths: each is read in its Windows form and layouts and duplicates compare as Windows folders.
function registeredWorktrees(root, git, platform = process.platform) {
  const windows = platform === 'win32';
  const { dirname, join, normalize } = windows ? win32 : posixPath;
  const records = readOf('the worktrees', () => parseWorktreeList(git(['worktree', 'list', '--porcelain', '-z']), platform));
  if (!records) throw new Error('the worktrees could not be read: git worktree list printed an unreadable registry');
  const legacy = join(root, '.claude', 'worktrees');
  const siblings = join(dirname(root), 'jobs');
  const paths = [];
  /** @type {Map<number, string>} */
  const worktrees = new Map();
  for (const record of records) {
    const { HEAD, branch } = record;
    const path = windows ? normalize(record.path) : record.path;
    if (join(path) !== path || paths.some((known) => sameFolder(known, path, platform))) throw new Error(`the worktree path ${path} is malformed or registered more than once`);
    paths.push(path);
    if ('bare' in record) continue;
    const detached = 'detached' in record;
    if (!FULL_COMMIT.test(HEAD) || (detached ? record.detached !== '' || 'branch' in record : !branch?.startsWith('refs/heads/'))) {
      throw new Error(`the worktree record for ${path} has no valid HEAD and branch or detached state`);
    }
    const folder = windows ? win32.basename(path) : basename(path);
    const layoutCard = sameFolder(dirname(path), siblings, platform) ? /^([1-9]\d*)$/.exec(folder)?.[1]
      : sameFolder(dirname(path), legacy, platform) ? /^job-([1-9]\d*)$/.exec(folder)?.[1] : undefined;
    const branchCard = JOB_BRANCH_REF.exec(branch ?? '')?.[1];
    if (branchCard && layoutCard && branchCard !== layoutCard) {
      throw new Error(`the worktree ${path} identifies different cards by path and branch ${branch}`);
    }
    const card = Number(detached ? layoutCard : branchCard);
    if (!card) continue;
    if (worktrees.has(card)) throw new Error(`more than one worktree is registered for card ${card}`);
    worktrees.set(card, path);
  }
  return worktrees;
}

// The cards with a local branch job/N, a registered job worktree or an open draft pull request from a branch job/N, in card
// order: card → `{ branch, worktree, draft }`, with the worktree's registered path and the pull request's number.
/** @param {{ worktrees: Map<number, string>, git: (args: string[]) => string, gh: (args: string[]) => string }} reads */
function jobSources({ worktrees, git, gh }) {
  /** @type {Map<number, { branch: boolean, worktree: string | undefined, draft: number | undefined }>} */
  const sources = new Map();
  const of = (card) => {
    let source = sources.get(card);
    if (!source) sources.set(card, (source = { branch: false, worktree: undefined, draft: undefined }));
    return source;
  };
  for (const ref of readOf('the job branches', () => git(['for-each-ref', '--format=%(refname)', 'refs/heads/job/'])).split(/\r?\n/)) {
    const card = JOB_BRANCH_REF.exec(ref)?.[1];
    if (card) of(Number(card)).branch = true;
  }
  for (const [card, path] of worktrees) of(card).worktree = path;
  const drafts = readOf('the open draft pull requests', () => JSON.parse(gh(DRAFT_READ)));
  if (!Array.isArray(drafts) || !drafts.every((pull) => Number.isInteger(pull?.number) && typeof pull.headRefName === 'string')) {
    throw new Error('the open draft pull requests could not be read: gh pr list printed no list of pull requests');
  }
  if (drafts.length >= DRAFT_LIMIT) throw new Error(`the open draft pull requests could not all be read: gh pr list reached its limit of ${DRAFT_LIMIT}`);
  for (const { number, headRefName } of drafts) {
    const card = JOB_BRANCH.exec(headRefName)?.[1];
    if (card && of(Number(card)).draft === undefined) of(Number(card)).draft = number;
  }
  return new Map([...sources].sort(([a], [b]) => a - b));
}

// The address of a live terminal running a program for each card of `worktrees` (card → its job worktree): one labelled as
// the card's job in space `space`, where there is one, or one whose folder is the card's job worktree or inside it. Each is
// judged by their native activity, with marked Windows launchers also considered for explicit runtime verification.
// A running holder wins over a stopped job. Throws when a listing or the record of a listed or matched terminal cannot be read.
/** @param {{ hc: HerdrCommand, space: string | undefined, worktrees: Map<number, string | undefined>, except?: string, platform?: NodeJS.Platform, stoppedWindowsLaunchers?: boolean }} options */
async function runningTerminals({ hc, space, worktrees, except, platform = process.platform, stoppedWindowsLaunchers = false }) {
  /** @type {Map<number, { address: string, stopped: string | undefined }>} */
  const running = new Map();
  const read = new Map();
  const judge = async (address, card) => {
    if (address === except && except !== undefined) return;
    if (!read.has(address)) {
      read.set(address, await readRecord(hc, address, 'tell whether it is running and its status', (record) => {
        const state = interpretTerminal(record, true);
        // Classify the marked launcher before checking its foreground so an ambiguous record cannot fall through to replacement.
        const launcher = stoppedWindowsLaunchers && stoppedKind(state) && isLaunchCommand(record.argv, 'launch-job')
          && windowsAbsolutePath(record.argv[0]);
        return { ...state, running: state.running || Boolean(launcher) };
      }));
    }
    const state = read.get(address);
    const owner = card ?? Number(state.labels?.['fabraik.card']);
    if (!state.running || !worktrees.has(owner)) return;
    const stopped = stoppedKind(state);
    const previous = running.get(owner);
    if (!previous || (previous.stopped && !stopped)) running.set(owner, { address, stopped });
  };
  if (space) {
    for (const { address, state } of await jobTerminals(hc, ['fabraik.role=job', `fabraik.space=${space}`])) {
      if (isLive(address, state)) await judge(address, undefined);
    }
  }
  for (const { address, state, cwd } of await jobTerminals(hc, [])) {
    if (!isLive(address, state)) continue;
    if (read.has(address) && cwd === undefined) continue;
    if (typeof cwd !== 'string') throw new Error(`hc ls listed terminal ${address} with no readable folder`);
    for (const [card, path] of worktrees) {
      if (path && (platform === 'win32' ? insideFolder(cwd, path) : cwd === path || cwd.startsWith(path + sep))) await judge(address, card);
    }
  }
  return running;
}

// The verdict on each card of `sources` (see jobSources), in card order, as `{ card, verdict, detail }` and, on `stopped`, the
// terminal's `address`, the first that applies after the card is known and its comments were read: `running` where
// `running` (see runningTerminals) names a terminal that is not stopped; `held` where its board card in `cards`
// is closed or a proposal, its comments in `details` (fetchCardDetails) hold one whose first line starts `Needs owner:`, its
// column is not one of UNDERWAY_STATUSES, or it is in AWAITING_PUSH without the show-me-first marker; `stopped` where `running` names a terminal the coordinator has stopped, with its kind,
// and no hold applies; `elsewhere` where it has only a draft pull request and its newest claim names no claim, another
// machine than `hostname` or a cloud build; else `continue`, naming its sources. An open card is in `cards` only
// from the board read, so one absent from it throws, as does one whose comments could not be read, whose older comments
// were not read and the answer depends on them, or a card in AWAITING_PUSH with a label that is not text.
function unfinishedVerdicts({ root, sources, cards, details, running, hostname }) {
  return [...sources].map(([card, { branch, worktree, draft }]) => {
    const verdict = (kind, detail, address) => ({ card, verdict: kind, detail, ...(address && { address }) });
    const terminal = running.get(card);
    const board = cards.get(card);
    if (!board) throw new Error(`card ${cardRef(card)} is open but not on the board read`);
    const read = details.get(card);
    if (read.unavailable !== undefined) throw new Error(`card ${cardRef(card)}'s comments could not be read: ${read.unavailable}`);
    if (terminal && !terminal.stopped) return verdict('running', `terminal ${terminal.address}`);
    if (board.state !== 'OPEN') return verdict('held', 'its card is closed');
    if (cardIneligibility(board)) return verdict('held', 'its card is a proposal');
    if (read.comments.some((comment) => comment.trimStart().startsWith('Needs owner:'))) return verdict('held', 'its card has a Needs owner: comment');
    // A Needs owner: comment or the newest claim may be among the older comments.
    if (read.commentsUnavailable !== null) throw new Error(`card ${cardRef(card)}'s older comments were not read: ${read.commentsUnavailable}`);
    if (!UNDERWAY_STATUSES.includes(board.status)) return verdict('held', `its card is in ${board.status}`);
    if (board.status === AWAITING_PUSH && !showFirstAmong(card, board.labels)) return verdict('held', `its card is in ${AWAITING_PUSH} without show-me-first`);
    if (terminal) return verdict('stopped', `${terminal.stopped}, terminal ${terminal.address}`, terminal.address);
    if (!branch && !worktree) {
      const { machine, runtime } = newestClaim(read.comments);
      const pull = `draft pull request ${cardRef(draft)}`;
      if (machine === undefined) return verdict('elsewhere', `${pull}, no claim names this machine`);
      if (machine !== hostname || runtime === CLOUD_RUNTIME) return verdict('elsewhere', `${pull}, claimed by ${[machine, runtime].filter(Boolean).join(', ')}`);
    }
    const named = [branch && `branch job/${card}`, worktree && `worktree ${relative(root, worktree)}`, draft !== undefined && `draft pull request ${cardRef(draft)}`];
    return verdict('continue', named.filter(Boolean).join(', '));
  });
}

// The verdicts of unfinishedVerdicts on the unfinished jobs, or on card `only`'s alone where it is given, an empty list where
// there is none. It reads the repository's job branches and worktrees through `git`, the open draft pull requests, the board
// and the comments of each card found through the gated `gh`, and Herdr through `hc`. A card missing from the board read is
// read from its issue: a closed one enters `cards` as closed, an open one throws in unfinishedVerdicts, and one whose issue cannot
// be read throws here, naming the card and the cause; it throws, naming the cause, where any read fails.
/** @param {{ root: string, git: (args: string[]) => string, gate: ReturnType<typeof trackerGate>, board?: import('./board.mjs').BoardIdentity, hc: HerdrCommand, space: string | undefined, hostname: string, only?: number, platform?: NodeJS.Platform, worktrees?: Map<number, string>, except?: string, stoppedWindowsLaunchers?: boolean }} reads */
async function unfinishedJobs({ root, git, gate, board, hc, space, hostname, only, platform = process.platform,
  worktrees = registeredWorktrees(root, git, platform), except, stoppedWindowsLaunchers }) {
  const { gh } = gate;
  const sources = jobSources({ worktrees, git, gh });
  if (only !== undefined) for (const card of sources.keys()) if (card !== only) sources.delete(card);
  if (sources.size === 0) return [];
  const numbers = [...sources.keys()];
  const cards = new Map(readOf('the board', () => fetchBoard(gh, { board })).map(normalizeItem).map((card) => [card.number, card]));
  for (const card of numbers) {
    if (cards.has(card)) continue;
    const { state } = readOf(`card ${cardRef(card)}'s issue`, () => JSON.parse(gh(['issue', 'view', String(card), '--repo', claimRepository(board), '--json', 'state'])));
    if (state === 'CLOSED') cards.set(card, { state });
  }
  const details = fetchCardDetails(gh, numbers, undefined, board);
  gate.check();
  const running = await runningTerminals({ hc, space, except, platform, stoppedWindowsLaunchers,
    worktrees: new Map([...sources].map(([card, { worktree }]) => [card, worktree])) });
  return unfinishedVerdicts({ root, sources, cards, details, running, hostname });
}

const verdictLine = ({ card, verdict, detail }) => `${cardRef(card)} ${verdict}: ${detail}`;

// Prints one line per unfinished job in card order, `#N <verdict>: <detail>` (see unfinishedVerdicts), or that there is none.
// A job is unfinished where its card has a local branch job/N, a job worktree or an open draft pull request. Exit 0 complete;
// 1 where any read fails or answers what it does not read: it prints `Unfinished jobs unknown: <cause>` and no verdict, since
// a job that cannot be seen is not gone.
/** @param {TrackerTools & { root: string, herdrApp: HerdrCommand, hc: HerdrCommand, git: (args: string[]) => string, hostname: string, platform?: NodeJS.Platform }} options */
export async function listUnfinished({ root, herdrApp, hc, git, hostname, print, platform = process.platform, ...tracker }) {
  const gate = trackerGate(tracker.rawGh);
  let verdicts;
  try {
    const here = localProjectSpaces(await listSpaces(herdrApp), root, platform);
    if (here.length > 1) throw new Error(manySpaces(here, root));
    verdicts = await unfinishedJobs({ root, git, gate, board: tracker.readBoard?.(gate.gh), hc, space: here[0]?.id, hostname, platform });
  } catch (error) {
    const ended = gate.ended(print);
    if (ended !== undefined) return ended;
    print(`Unfinished jobs unknown: ${oneLine(/** @type {Error} */ (error).message)}`);
    return 1;
  }
  const ended = gate.ended(print);
  if (ended !== undefined) return ended;
  if (verdicts.length === 0) print('There is no unfinished job.');
  for (const verdict of verdicts) print(verdictLine(verdict));
  return 0;
}

const V4_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The RUN_START form merge-evidence.mjs reads; a second copy, because that module does not export it and is outside this tool.
const RUN_START = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const ROOT_THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BIND_FIELDS = 'card,parentAddress,repositoryId,root,runStart,terminalAddress,terminalCreatedMs,threadId,version';

// Both the host writer and the reader locate the acknowledgment from the canonical root and native address.
export function codexBindingPath(root, address, env = process.env) {
  if (process.platform !== 'linux') throw new Error('Codex bind records require Linux');
  if (!managedPath(root) || realpathSync(root) !== root) throw new Error('Codex bind root is not canonical');
  if (typeof address !== 'string' || !LOCAL_HERDR_TERMINAL.test(address)) throw new Error('Codex bind terminal address is not local');

  const state = env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  if (!managedPath(state)) throw new Error('Codex bind state path must be physical and absolute');
  const key = createHash('sha256').update(`${root}\0${address}`).digest('hex');
  return join(state, 'fabraik-lead', 'codex-delivery', `bind-${key}.json`);
}

// The host acknowledgment for this canonical root and address, or an error naming the unavailable check.
export function readCodexBinding({ root, address, env = process.env }) {
  const path = codexBindingPath(root, address, env);
  const delivery = dirname(path);
  const lead = dirname(delivery);
  let binding;
  try {
    for (const folder of [lead, delivery]) {
      if (!isCanonicalLeadFolder(folder)) throw new Error(`${basename(folder)} must be an owned, physical 0700 directory`);
    }
    // Name link refusals before the checked reader independently verifies the opened file's identity and permissions.
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) throw new Error('record is a symbolic link');
    if (entry.isFile() && entry.nlink !== 1) throw new Error('record is not a single-link file');
    binding = readManagedRecord(path);
  } catch (error) {
    const cause = /** @type {Error} */ (error).message;
    throw new Error(`Codex bind record could not be read: ${cause}`);
  }
  return validateCodexBinding(binding, root, address);
}

/** @typedef {{ version: 1, root: string, repositoryId: string, card: number, runStart: string, terminalAddress: string, terminalCreatedMs: number, parentAddress: string, threadId: string }} CodexBinding */

/** @returns {CodexBinding} */
function validateCodexBinding(binding, root, address) {
  if (!binding || typeof binding !== 'object' || Object.keys(binding).sort().join(',') !== BIND_FIELDS || binding.version !== 1) {
    throw new Error('Codex bind record has an invalid schema or version');
  }
  if (binding.root !== root) throw new Error('Codex bind record has a different root');
  if (binding.terminalAddress !== address) throw new Error('Codex bind record has a different terminal address');
  if (typeof binding.repositoryId !== 'string' || !/^[A-Za-z0-9_+/=-]+$/.test(binding.repositoryId)) {
    throw new Error('Codex bind record has an invalid repository ID');
  }
  if (!Number.isSafeInteger(binding.card) || binding.card < 1) throw new Error('Codex bind record has an invalid card');
  const run = typeof binding.runStart === 'string' && RUN_START.test(binding.runStart) ? Date.parse(binding.runStart) : NaN;
  if (!Number.isFinite(run) || new Date(run).toISOString() !== binding.runStart.replace('Z', '.000Z')) {
    throw new Error('Codex bind record has an invalid UTC run start');
  }
  if (!Number.isSafeInteger(binding.terminalCreatedMs) || binding.terminalCreatedMs < 1) {
    throw new Error('Codex bind record has an invalid terminal creation time');
  }
  if (typeof binding.parentAddress !== 'string' || !LOCAL_HERDR_TERMINAL.test(binding.parentAddress) || binding.parentAddress === address) {
    throw new Error('Codex bind record has an invalid parent address');
  }
  if (typeof binding.threadId !== 'string' || !ROOT_THREAD.test(binding.threadId)) throw new Error('Codex bind record has an invalid root thread');
  return binding;
}

// The shell's inherited values locate and correlate the host acknowledgment. Herdr supplies the current terminal identity.
/** @param {{ root: string, hc: HerdrCommand }} options */
export async function readLiveCodexBinding({ root, hc }) {
  const { HC_TERMINAL_ID: address, CODEX_THREAD_ID: thread } = process.env;
  if (!address || !LOCAL_HERDR_TERMINAL.test(address)) throw new Error('HC_TERMINAL_ID must name a local terminal');
  if (!thread || !ROOT_THREAD.test(thread)) throw new Error('CODEX_THREAD_ID must name a canonical root thread');
  const live = await readRecord(hc, address, 'read the live terminal for binding', (record) => record);
  if (live?.address !== address) throw new Error('Herdr reported a different terminal address');
  if (live.state !== 'live') throw new Error('the Herdr terminal is not live');
  if (live.cwd !== root) throw new Error('the live Herdr cwd does not match the canonical root');
  const labels = live.labels;
  if (labels?.['fabraik.role'] !== 'job') throw new Error('the live Herdr role is not job');
  if (labels['fabraik.runtime'] !== 'codex') throw new Error('the live Herdr runtime is not Codex');

  const binding = readCodexBinding({ root, address });
  if (live.created_ms !== binding.terminalCreatedMs) throw new Error('the live Herdr terminal creation time differs from the bind record');
  if (live.parent !== binding.parentAddress) throw new Error('the live Herdr parent differs from the bind record');
  if (labels['fabraik.card'] !== String(binding.card)) throw new Error('the live Herdr card differs from the bind record');
  if (labels['fabraik.runstart'] !== binding.runStart) throw new Error('the live Herdr run start differs from the bind record');
  if (thread !== binding.threadId) throw new Error('CODEX_THREAD_ID differs from the bind record thread');
  return binding;
}

// The labels a resumed session's replacement must carry with the same values as the records it replaces.
const RESUMED_LABELS = ['fabraik.card', 'fabraik.session', 'fabraik.runstart', 'fabraik.workflow', 'fabraik.model', 'fabraik.effort'];
const RUNTIME_NAMES = { claude: 'Claude Code', codex: 'Codex' };
const CODEX_JOB_FLAGS = ['--no-daemon', '--enable', 'default_mode_request_user_input'];
const CODEX_LAUNCH_HELD = 'Codex child launch is held pending job binding and guard activation';
const WORKFLOW_ROOT_MARK = 'FABRAIK_WORKFLOW_ROOT=';
export const ENVIRONMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
// The launch marks of a job; only a Claude job carries its pinned workflow root `workflowRoot`.
const jobLaunchMarks = (card, runStart, workflowRoot) => [LAUNCH_PROGRAM, `PRE_APPROVED_RUN_SESSION=${runStart}`,
  `PRE_APPROVED_RUN_CARD=${card}`, 'FABRAIK_COORDINATED_JOB=1', ...(workflowRoot === undefined ? [] : [`${WORKFLOW_ROOT_MARK}${workflowRoot}`])];

// Leaves the store's copy of `commit` verified, repairing it, which prints the paths it moves, where it fails the check.
function ensureWorkflowSnapshot(root, commit, dir) {
  try {
    verifyWorkflowSnapshot({ cwd: root, commit, dir });
  } catch {
    repairWorkflowSnapshot({ cwd: root, commit });
  }
}

// The workflow version one Claude job record claims: `{ commit, mark }` from the workflow root mark its retained launch argv
// carries, which its `fabraik.workflow` label must match; `{ commit }` from the label alone where Herdr kept no launch argv,
// as on a restored shell; null for a pre-pin record, which has neither; or `{ cause }`.
function recordWorkflow({ address, native, labels }) {
  const label = labels?.['fabraik.workflow'];
  const argv = Array.isArray(native?.argv) ? native.argv : [];
  const launched = argv[0] === LAUNCH_PROGRAM;
  const program = argv.findIndex((word, i) => i > 0 && !ENVIRONMENT_WORD.test(word));
  const environment = launched ? argv.slice(1, program === -1 ? argv.length : program) : [];
  const marks = environment.filter((word) => word.startsWith(WORKFLOW_ROOT_MARK)).map((word) => word.slice(WORKFLOW_ROOT_MARK.length));
  if (marks.length > 1) return { cause: `its record ${address} carries more than one workflow root mark` };
  const [mark] = marks;
  if (mark !== undefined) {
    const commit = basename(mark);
    if (!FULL_COMMIT.test(commit)) return { cause: `its record ${address} carries the workflow root mark ${mark}, which names no commit` };
    if (label !== commit) return { cause: `its record ${address} carries the workflow root mark ${mark} but the fabraik.workflow label ${label}` };
    return { commit, mark };
  }
  if (label === undefined) return null;
  if (launched) return { cause: `its record ${address} carries the fabraik.workflow label ${label} but no workflow root mark` };
  if (typeof label !== 'string' || !FULL_COMMIT.test(label)) return { cause: `its record ${address} carries the fabraik.workflow label ${label}, which is no commit` };
  return { commit: label };
}

/** @typedef {{ status: 'ready', executable: string, verifyExecutable: () => void }} CodexHookPreflight */

const isCodexExecutablePath = (path) => typeof path === 'string' && isAbsolute(path) && resolve(path) === path && basename(path) === 'codex';
const CODEX_RELEASE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

// A versioned install keeps a normal update from replacing the executable that answered hooks/list.
/** @param {string} executable
 * @param {(release: string) => string} findRelease */
export function requireVersionedCodex(executable, findRelease) {
  const diagnosis = 'the native executable does not match a version-addressed mise Codex installation';
  if (!isCodexExecutablePath(executable)) throw new Error(diagnosis);
  const releaseDir = dirname(dirname(executable));
  const release = basename(releaseDir);
  if (!CODEX_RELEASE.test(release) || executable !== join(releaseDir, 'bin', 'codex')) throw new Error(diagnosis);
  try {
    if (lstatSync(executable).isFile() && realpathSync.native(executable) === executable) {
      accessSync(executable, constants.X_OK);
      if (findRelease(release) === releaseDir) return;
    }
  } catch (cause) {
    throw new Error(diagnosis, { cause });
  }
  throw new Error(diagnosis);
}

// A Codex record with a lost label must not fall through to the historic Claude session-label path.
function isCodexJobRecord({ native }) {
  const argv = Array.isArray(native.argv) ? native.argv : [];
  const executable = argv[0] === LAUNCH_PROGRAM ? argv.slice(1).find((arg) => typeof arg === 'string' && !arg.includes('=')) : argv[0];
  return native.labels?.['fabraik.runtime'] === 'codex' || native.agent === 'codex' || native.foreground?.name === 'codex'
    || (typeof executable === 'string' && basename(executable) === 'codex');
}

const jobRuntimeName = (name) => name === 'claude' || name === 'codex' ? name : undefined;

// Trust the foreground of a stopped job only when its available runtime evidence agrees.
function stoppedJobRuntime({ argv, foreground, labels, agent }, root, platform, node) {
  const windows = platform === 'win32';
  const launcher = windows && isLaunchCommand(argv, 'launch-job');
  const program = launcher || argv[0] === LAUNCH_PROGRAM
    ? argv.slice(launcher ? 3 : 1).find((arg) => typeof arg === 'string' && !ENVIRONMENT_WORD.test(arg))
    : argv[0];
  const retained = typeof program === 'string'
    ? jobRuntimeName(windows ? win32.basename(program).toLowerCase().replace(/\.exe$/, '') : basename(program))
    : undefined;

  let runtime = jobRuntimeName(foreground.name);
  if (launcher) {
    if (retained !== 'claude' || !windowsAbsolutePath(argv[0]) || !windowsAbsolutePath(node) || !sameFolder(argv[0], node, 'win32')
      || !windowsAbsolutePath(argv[1]) || !sameFolder(argv[1], win32.join(root, 'scripts', 'coordinator.mjs'), 'win32')) return undefined;
    const live = foreground.argv;
    if (runtime === undefined && isLaunchCommand(live, 'launch-job') && typeof foreground.name === 'string'
      && foreground.name.toLowerCase() === win32.basename(argv[0]).toLowerCase()
      && windowsAbsolutePath(live[0]) && sameFolder(live[0], argv[0], 'win32')
      && windowsAbsolutePath(live[1]) && sameFolder(live[1], argv[1], 'win32')
      && argv.every((arg) => typeof arg === 'string') && isDeepStrictEqual(live.slice(2), argv.slice(2))) {
      runtime = retained;
    }
  }

  if (runtime === 'codex' && (labels?.['fabraik.session'] !== undefined || labels?.['fabraik.workflow'] !== undefined)) return undefined;
  const label = labels?.['fabraik.runtime'];
  const reportedAgent = jobRuntimeName(agent);
  if ((retained === undefined || retained === runtime) && (label === undefined || label === runtime)
    && (reportedAgent === undefined || reportedAgent === runtime)) return runtime;
  return undefined;
}

/** @param {{ root: string, card: number, space: string, address: string, prior?: CodexBinding, parent?: string, argv?: string[], replacement?: boolean, choice?: { model: string, effort: string } }} options `choice` is the predecessor's recorded model and effort, which a replacement's labels must carry. */
function boundCodexJob(native, receipt, options) {
  const { root, card, space, address, prior, parent, argv, replacement = false, choice } = options;
  if (receipt == null) throw new Error(`the Codex binding at ${address} is unavailable`);
  const binding = validateCodexBinding(receipt, root, address);
  const labels = native?.labels;
  if (native?.address !== address || native.keep !== true || native.cwd !== root
    || native.created_ms !== binding.terminalCreatedMs || native.parent !== binding.parentAddress
    || (parent !== undefined && native.parent !== parent) || binding.card !== card
    || labels?.['fabraik.role'] !== 'job' || labels['fabraik.space'] !== space || labels['herdr.space'] !== space
    || labels['fabraik.runtime'] !== 'codex' || labels['fabraik.card'] !== String(card) || labels['fabraik.runstart'] !== binding.runStart) {
    throw new Error(`the Codex binding does not match the native job record at ${address}`);
  }
  if (prior && (binding.repositoryId !== prior.repositoryId || binding.runStart !== prior.runStart || binding.threadId !== prior.threadId)) {
    throw new Error(`the Codex binding at ${address} does not preserve the original repository, run and thread`);
  }
  if (!Array.isArray(native.argv) || !native.argv.every((arg) => typeof arg === 'string')) {
    throw new Error(`the Codex job at ${address} has unreadable native launch arguments`);
  }
  const marks = jobLaunchMarks(card, binding.runStart);
  const executable = native.argv[marks.length];
  const expected = argv ?? [...marks, isCodexExecutablePath(executable) ? executable : 'codex', ...CODEX_JOB_FLAGS];
  const hasLaunch = (!argv || native.argv.length === argv.length) && expected.every((arg, i) => native.argv[i] === arg);
  if (replacement) {
    const foreground = native.foreground;
    if (!hasLaunch || native.state !== 'live' || foreground?.name !== 'codex' || foreground.cwd !== root
      || !Number.isInteger(foreground.pid) || foreground.pid < 1) {
      throw new Error(`the replacement at ${address} lacks its expected native Codex launch and foreground`);
    }
    if (labels['fabraik.model'] !== choice?.model || labels['fabraik.effort'] !== choice?.effort) {
      throw new Error(`the replacement at ${address} does not carry its predecessor's fabraik.model and fabraik.effort labels`);
    }
  } else {
    // Herdr can restore an idle shell in the same kept terminal, replacing its original argv.
    const shell = isRestoredShell(native.argv);
    const idle = shell && native.state === 'live' && !interpretCoordinatorTerminal(address, native).running;
    if ((!idle && !(native.state === 'finished' && (hasLaunch || (!argv && shell)))) || (argv && !hasLaunch)) {
      throw new Error(`the Codex predecessor at ${address} is not a confirmed stopped record`);
    }
  }
  return binding;
}

// The issue repository of the cards on `board`.
const claimRepository = (board = CONFIGURED_BOARD) => `${board.owner}/${board.repository}`;
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;

function readClaimState(gh, card, board) {
  const { state, assignees, comments } = readOf('the claim card', () => JSON.parse(gh([
    'issue', 'view', String(card), '--repo', claimRepository(board), '--json', 'state,assignees,comments',
  ])));
  if (typeof state !== 'string' || !Array.isArray(assignees) || !assignees.every((entry) => nonempty(entry?.login))
    || !Array.isArray(comments) || !comments.every((entry) => typeof entry?.body === 'string')) {
    throw new Error('the card state, assignees or comments are incomplete');
  }
  const rows = fetchBoard(gh, { board });
  const cards = rows.filter(({ content }) => content?.number === card);
  if (cards.length !== 1 || !nonempty(cards[0].id) || rows.some(isContentUnresolved)) {
    throw new Error('the board does not show one unambiguous card');
  }
  const [item] = cards;
  const logins = assignees.map(({ login }) => login).sort();
  const index = comments.findLastIndex(({ body }) => isClaim(body));
  return { state, board: { ...normalizeItem(item), id: item.id }, logins, comments, claim: comments[index], position: index + 1 };
}

function claimStateEligible(read, status, login) {
  const { state, board, logins, comments } = read;
  return state === 'OPEN' && board.status === status && !cardIneligibility(board)
    && readyOnBoard({ ...board, status: 'Ready', assignees: [] })
    && isDeepStrictEqual([...board.assignees].sort(), logins) && logins.every((assignee) => assignee === login)
    && !comments.some(({ body }) => body.trimStart().startsWith('Needs owner:'));
}

function verifiedClaim(read, { card, runStart }, login, board) {
  if (!nonempty(login) || !claimStateEligible(read, 'In progress', login)) throw new Error('the card is not eligible for stale claim repair');
  const { claim, comments } = read;
  const prefix = `https://github.com/${claimRepository(board)}/issues/${card}#issuecomment-`;
  const claimedAt = Date.parse(claim?.createdAt);
  if (!nonempty(claim?.id) || claim.author?.login !== login || !RUN_START.test(claim.createdAt)
    || !(claimedAt >= Date.parse(runStart)) || new Date(claimedAt).toISOString() !== claim.createdAt.replace('Z', '.000Z')
    || newestClaim([claim.body]).runtime !== 'Codex'
    || typeof claim.url !== 'string' || !claim.url.startsWith(prefix) || !/^[1-9]\d*$/.test(claim.url.slice(prefix.length))
    || comments.filter((comment) => comment.id === claim.id || comment.url === claim.url).length !== 1) {
    throw new Error('the card has no unique current claim by this Codex job account since its run start');
  }
}

function verifyClaimHistory(items, binding, { claim, position, comments }, login) {
  if (!Array.isArray(items) || !items.every((entry) => nonempty(entry?.item?.id) && nonempty(entry.item.type) && nonempty(entry.turnId))
    || new Set(items.map(({ item }) => item.id)).size !== items.length) throw new Error('Codex claim history contains malformed or duplicate items');
  const command = new RegExp(`^/usr/bin/bash -lc 'node scripts/board-claim\\.mjs ${binding.card} --intake [A-Za-z0-9_./-]+ --runtime (?:Codex|"Codex")'$`);
  const matches = items.filter(({ item, completedAtMs }) => item.type === 'commandExecution' && typeof item.command === 'string'
    && command.exec(item.command)?.[0] === item.command
    && !(Number.isSafeInteger(completedAtMs) && completedAtMs > 0 && completedAtMs < binding.terminalCreatedMs));
  const [entry] = matches;
  const completed = entry?.completedAtMs;
  if (matches.length !== 1 || entry.item.cwd !== binding.root || entry.item.status !== 'completed' || entry.item.exitCode !== 0
    || entry.outputDeferred || !Number.isSafeInteger(completed) || completed < binding.terminalCreatedMs
    || completed < Date.parse(binding.runStart) || completed < Date.parse(claim.createdAt)
    || (entry.startedAtMs != null && (!Number.isSafeInteger(entry.startedAtMs) || entry.startedAtMs > completed))
    || typeof entry.item.aggregatedOutput !== 'string') throw new Error('no unique completed native Codex claim command proves this run');

  const lines = entry.item.aggregatedOutput.trimEnd().split(/\r?\n/);
  const wrote = `wrote: ${JSON.stringify(['claim', claim.body, claim.url])}`;
  const after = `after: ${JSON.stringify(['claim', position, login, claim.createdAt, claim.url, claim.body.trimStart().split(/[\r\n]/, 1)[0]])}`;
  const outcome = `outcome: Free: the session's own claim, comment ${position} at ${claim.url}, is the first new claim, so it holds the card`;
  const count = Number(/^after: \["comments",([1-9]\d*)\]$/.exec(lines.at(-2) ?? '')?.[1]);
  const writes = lines.filter((line) => line.startsWith('wrote: ["claim",'));
  const afterClaims = lines.filter((line) => line.startsWith('after: ["claim",')
    && (line.startsWith(`after: ["claim",${position},`) || line.includes(JSON.stringify(claim.url))));
  if (lines.at(-1) !== outcome || lines.filter((line) => line.startsWith('outcome: ')).length !== 1
    || !Number.isSafeInteger(count) || count < position || count > comments.length
    || writes.length !== 1 || writes[0] !== wrote || afterClaims.length !== 1 || afterClaims[0] !== after
    || lines.indexOf(wrote) >= lines.indexOf(after)) throw new Error('the Codex claim receipt does not match the newest tracker claim');
}

function repairedClaimState(read, before) {
  return claimStateEligible(read, 'Ready', undefined) && read.board.id === before.board.id && isDeepStrictEqual(read.claim, before.claim);
}

function repairClaim(gh, card, login, before, print, board) {
  let step = 'remove the assignee';
  let writeFailure;
  try {
    if (before.logins.length) gh(['issue', 'edit', String(card), '--repo', claimRepository(board), '--remove-assignee', login]);
    step = 'move the card to Ready';
    moveCards([{ issueNumber: card, statusName: 'Ready' }], gh, undefined, board);
  } catch (error) {
    writeFailure = `could not confirm the attempt to ${step}: ${oneLine(/** @type {Error} */ (error).message)}`;
  }
  let readBack;
  try {
    readBack = readClaimState(gh, card, board);
  } catch (error) {
    throw new Error(`${writeFailure ? `${writeFailure}; ` : ''}stale claim repair read-back failed: ${oneLine(/** @type {Error} */ (error).message)}`);
  }
  if (writeFailure || !repairedClaimState(readBack, before)) {
    throw new Error(`${writeFailure ? `${writeFailure}; ` : ''}stale claim repair read-back shows ${readBack.state}, ${readBack.board.status}, assignees ${JSON.stringify(readBack.logins)}; eligibility for resume is unconfirmed`);
  }
  print(`Card ${card}'s stale Codex claim was repaired and verified Ready and unassigned.`);
  return readBack;
}

// What a retained job prints when the owner named a model and effort.
const KEPT_CHOICE_LINE = (card) => `Card ${card} keeps the model and effort it started on; a named choice applies only to a job that starts fresh.`;

// Herdr restores a terminal whose job ended as a lone interactive shell, which carries no launch arguments.
function isRestoredShell(argv) {
  return argv.length === 1 && INTERACTIVE_SHELLS.has(basename(argv[0]));
}

// The model and effort a Codex job's record labels carry, or undefined where it carries neither and runs on Codex's own settings; they must equal the pair its launch `argv` carries. Between the job flags, with the `resume <thread>` of a job resumed on its bound `thread`, and the first `--`, a launch may carry only the `-m <model> -c model_reasoning_effort=<effort>` a start writes; a restored shell carries no launch and the labels stand alone.
function recordedCodexChoice(labels, argv, thread) {
  const model = labels?.['fabraik.model'];
  const effort = labels?.['fabraik.effort'];
  const launch = argv.slice(0, argv.includes('--') ? argv.indexOf('--') : argv.length);
  const shell = isRestoredShell(argv);
  const written = shell ? [] : launch.slice(launch.indexOf(CODEX_JOB_FLAGS.at(-1)) + 1);
  const carried = written[0] === 'resume' && written[1] === thread ? written.slice(2) : written;
  if (carried.length > 0 && !(carried.length === 4 && carried[0] === '-m' && carried[2] === '-c' && carried[3].startsWith('model_reasoning_effort='))) {
    throw new Error(`its launch arguments carry ${carried.join(' ')}, not the one -m <model> -c model_reasoning_effort=<effort> a start writes; its record was kept`);
  }
  const argvModel = carried[1];
  const argvEffort = carried[3]?.slice('model_reasoning_effort='.length);
  if (model === undefined && effort === undefined) {
    if (argvModel === undefined) return undefined;
    throw new Error(`its launch arguments carry ${argvModel} and ${argvEffort} but its record has no fabraik.model and fabraik.effort labels; its record was kept`);
  }
  if (effort === undefined) throw new Error('its record carries fabraik.model but no fabraik.effort; its record was kept');
  if (model === undefined) throw new Error('its record carries fabraik.effort but no fabraik.model; its record was kept');
  if (!CODEX_MODELS.includes(model) || !EFFORT_LEVELS.includes(effort)) {
    throw new Error(`its fabraik.model and fabraik.effort labels ${model} and ${effort} are not a Codex model and effort; its record was kept`);
  }
  if (shell) return { model, effort };
  if (argvModel === undefined) {
    throw new Error(`its fabraik.model and fabraik.effort labels ${model} and ${effort} disagree with its launch arguments, which carry none; its record was kept`);
  }
  if (argvModel !== model || argvEffort !== effort) {
    throw new Error(`its fabraik.model and fabraik.effort labels ${model} and ${effort} disagree with its launch arguments ${argvModel} and ${argvEffort}; its record was kept`);
  }
  return { model, effort };
}

// The session card `card`'s job `records` hold, and whether it can be resumed: `{ session, runStart, workflow, model?, effort? }`, its workflow
// `{ commit, mark? }` or undefined for a pre-pin job (see recordWorkflow) and its recorded fabraik.model and fabraik.effort, both
// absent for a job recorded before they were labelled and then taken from the one model and effort its records' launch arguments carry
// (ANTHROPIC_MODEL and CLAUDE_CODE_EFFORT_LEVEL entries before the first `claude` element), or `{ session, cause }` where the records disagree,
// a label is malformed, or `transcript(session)` finds no regular transcript file ('file'; 'link' or undefined refuse). The
// session is checked as a v4 UUID before it names any path.
function recordedSession(records, transcript) {
  const recorded = (label, of = records) => [...new Set(of.map(({ labels }) => labels?.[label]))];
  const sessions = recorded('fabraik.session');
  const runStarts = recorded('fabraik.runstart');
  const [session] = sessions;
  const [runStart] = runStarts;
  if (sessions.length > 1) {
    return { session, cause: `its records carry different sessions (${records.map(({ address, labels }) => `${address} ${labels?.['fabraik.session']}`).join(', ')})` };
  }
  if (typeof session !== 'string' || !V4_UUID.test(session)) return { session, cause: 'its fabraik.session label is no v4 UUID' };
  if (runStarts.length > 1) return { session, cause: `its records carry different run starts (${runStarts.join(', ')})` };
  if (typeof runStart !== 'string' || !RUN_START.test(runStart)) {
    return { session, cause: `its fabraik.runstart label ${runStart} is not a run start in the YYYY-MM-DDTHH:MM:SSZ form` };
  }
  let kind;
  try {
    kind = transcript(session);
  } catch (error) {
    return { session, cause: `its transcript ${session}.jsonl could not be looked for: ${/** @type {Error} */ (error).message}` };
  }
  if (kind === 'link') return { session, cause: `its transcript ${session}.jsonl is a symbolic link, not a file` };
  if (kind !== 'file') return { session, cause: `no Claude project folder holds its transcript ${session}.jsonl` };
  // The labelled records form the pair; each is judged against its own launch arguments, which must carry the pair when they hold `claude`, and the unlabelled records' launch arguments against that pair.
  const choosing = records.filter(({ labels }) => labels?.['fabraik.model'] !== undefined || labels?.['fabraik.effort'] !== undefined);
  const models = recorded('fabraik.model', choosing);
  const efforts = recorded('fabraik.effort', choosing);
  const [model] = models;
  const [effort] = efforts;
  if (models.length > 1) return { session, cause: `its records carry different fabraik.model labels (${models.join(', ')})` };
  if (model !== undefined && !(typeof model === 'string' && MODEL_NAME.test(model))) return { session, cause: `its fabraik.model label ${model} is not a model name` };
  if (efforts.length > 1) return { session, cause: `its records carry different fabraik.effort labels (${efforts.join(', ')})` };
  if (effort !== undefined && !EFFORT_LEVELS.includes(effort)) return { session, cause: `its fabraik.effort label ${effort} is not one of ${EFFORT_LEVELS.join(', ')}` };
  if (model !== undefined && effort === undefined) return { session, cause: 'its record carries fabraik.model but no fabraik.effort' };
  if (effort !== undefined && model === undefined) return { session, cause: 'its record carries fabraik.effort but no fabraik.model' };
  for (const record of choosing) {
    const launched = launchedChoice([record]);
    if (launched?.cause) return { session, cause: launched.cause };
    const { 'fabraik.model': labelled, 'fabraik.effort': level } = record.labels;
    if (launched === undefined && Array.isArray(record.native?.argv) && record.native.argv.includes('claude')) {
      return { session, cause: `its fabraik.model and fabraik.effort labels ${labelled} and ${level} disagree with its launch arguments, which carry none` };
    }
    if (launched && (launched.model !== labelled || launched.effort !== level)) {
      return { session, cause: `its fabraik.model and fabraik.effort labels ${labelled} and ${level} disagree with its launch arguments ${launched.model} and ${launched.effort}` };
    }
  }
  const launch = launchedChoice(records.filter((record) => !choosing.includes(record)));
  if (launch?.cause) return { session, cause: launch.cause };
  if (launch && model !== undefined && (launch.model !== model || launch.effort !== effort)) {
    return { session, cause: `its fabraik.model and fabraik.effort labels ${model} and ${effort} disagree with its launch arguments ${launch.model} and ${launch.effort}` };
  }
  const claims = records.map(recordWorkflow);
  const refused = claims.find((claim) => claim?.cause);
  if (refused) return { session, cause: refused.cause };
  const versions = [...new Set(claims.map((claim) => claim?.commit))];
  if (versions.length > 1) {
    return { session, cause: `its records carry different workflow versions (${records.map(({ address }, i) => `${address} ${claims[i]?.commit ?? 'none'}`).join(', ')})` };
  }
  const workflow = claims.find((claim) => claim?.mark) ?? claims[0] ?? undefined;
  return { session, runStart, workflow, model: model ?? launch?.model, effort: effort ?? launch?.effort };
}

// The model and effort the launch arguments of job `records` carry, as `{ model, effort }`; undefined where no record's carry either, or `{ cause }` where one repeats a variable, is a half pair, malformed, or the pairs differ.
function launchedChoice(records) {
  const pairs = [];
  for (const { native } of records) {
    const argv = Array.isArray(native?.argv) ? native.argv : [];
    const runtime = argv.indexOf('claude');
    const launch = runtime < 0 ? argv : argv.slice(0, runtime);
    const entries = (variable) => launch.filter((arg) => typeof arg === 'string' && arg.startsWith(`${variable}=`));
    const repeated = ['ANTHROPIC_MODEL', 'CLAUDE_CODE_EFFORT_LEVEL'].find((variable) => entries(variable).length > 1);
    if (repeated) return { cause: `its launch arguments carry ${repeated} more than once` };
    const [model] = entries('ANTHROPIC_MODEL');
    const [effort] = entries('CLAUDE_CODE_EFFORT_LEVEL');
    if (model === undefined && effort === undefined) continue;
    if (effort === undefined) return { cause: 'its launch arguments carry ANTHROPIC_MODEL but no CLAUDE_CODE_EFFORT_LEVEL' };
    if (model === undefined) return { cause: 'its launch arguments carry CLAUDE_CODE_EFFORT_LEVEL but no ANTHROPIC_MODEL' };
    const name = model.slice('ANTHROPIC_MODEL='.length);
    const level = effort.slice('CLAUDE_CODE_EFFORT_LEVEL='.length);
    if (!MODEL_NAME.test(name)) return { cause: `its launch arguments carry ${model}, which is not a model name` };
    if (!EFFORT_LEVELS.includes(level)) return { cause: `its launch arguments carry ${effort}, which is not one of ${EFFORT_LEVELS.join(', ')}` };
    pairs.push({ model: name, effort: level });
  }
  const [first] = pairs;
  const other = pairs.find(({ model, effort }) => model !== first.model || effort !== first.effort);
  if (other) return { cause: `its records were launched on different models and efforts (${first.model} at ${first.effort}, ${other.model} at ${other.effort})` };
  return first;
}

// Ends and removes the replacement terminal `address`; undefined, or why it could not.
async function removeReplacement(hc, address) {
  for (const step of ['kill', 'rm']) {
    const done = await hc([step, address]);
    if (done.code !== 0) return `hc ${step} ${address} failed: ${done.stderr.trim() || `exit ${done.code}`}`;
  }
  return undefined;
}

// The prompts a job session starts with, and is resumed with after a restart.
export const jobPrompt = (card) => `Run the resume skill for card #${card} as a Herdr job.`;
const resumePrompt = (card) => `Your session was resumed after a restart. If you were waiting on the owner, first re-run node scripts/board.mjs --waits ${card} --herdr; if it still names show-me-first, ask again through your question menu with the answer I removed the marker. Otherwise carry on with card #${card}.`;
const bindFirst = 'First run exactly node scripts/coordinator.mjs bind-job from the integration root. Stop if it fails. ';

// The coordinator setting of fetched main, or a throw naming the specific fault: readCoordinator redacts the validator's refusal for the guard, and the coordinator's own output may name it (doc-lint and the fabraik check print the same refusals).
function coordinatorSetting(git) {
  try {
    return readCoordinator({ git, includeInstalled: true });
  } catch (error) {
    let text;
    try {
      text = git(['show', 'refs/remotes/origin/main:.agents/factory-settings.json']);
    } catch {
      throw error;
    }
    readSettingsHeader(text, '.agents/factory-settings.json on fetched main');
    throw error;
  }
}

// The project space as listed now, its sole running Coordinator terminal and that terminal's runtime, or a throw where
// terminal `parent` is not the one running Claude, Codex or Antigravity Coordinator in the space of `coordinatorRoot` (see
// coordinatorTerminals) or the project space is not `space`.
/** @param {{ root: string, coordinatorRoot?: string, herdrApp: HerdrCommand, hc: HerdrCommand, space: string, parent: string, platform?: string }} options */
async function soleCoordinator({ root, coordinatorRoot = root, herdrApp, hc, space, parent, platform = process.platform }) {
  const { space: currentSpace, terminals } = await coordinatorTerminals({ root, coordinatorRoot, herdrApp, hc, platform });
  const running = terminals.filter((terminal) => terminal.running);
  const [coordinator] = running;
  const runtime = coordinator?.runtime ?? COORDINATOR_PROGRAMS.get(coordinator?.foregroundName);
  if (currentSpace?.id !== space || running.length !== 1 || ![...COORDINATOR_PROGRAMS.values()].includes(runtime)
    || coordinator.address !== parent) {
    throw new Error(`HC_TERMINAL_ID ${parent} is not the sole running Claude, Codex or Antigravity Coordinator in space ${space}`);
  }
  return { currentSpace, coordinator, runtime };
}

/** @typedef {{ readFile: (field: string, limit: number) => Buffer, readLink: (field: string) => string, close: () => void }} ProcessHandle */
/** @typedef {{ run: (tool: string, argv: string[], input?: string) => { status: number | null, stdout: string, stderr: string }, openProcess?: (pid: number) => ProcessHandle, socket?: string, callerPid?: number, accountHome?: () => string, resolveWindowsPath?: (path: string, kind: 'file' | 'directory') => string }} ManualProcessOps */
/** @typedef {{ address: string, cwd: string, pid: number }} ManualTerminal */
/** @typedef {ManualTerminal & { createdMs: number, reason: string | null }} PosixTerminal */
/** @typedef {{ pid: number, instance: string }} PosixHolder */

function openLinuxProcess(pid) {
  const directory = openSync(`/proc/${pid}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  // Resolve every scoped read from the open process directory so PID reuse cannot redirect it.
  const path = (field) => `/proc/self/fd/${directory}/${field}`;
  return {
    readFile(field, limit) {
      const bytes = Buffer.alloc(limit + 1);
      const fd = openSync(path(field), constants.O_RDONLY);
      try {
        let length = 0;
        while (length < bytes.length) {
          const count = readSync(fd, bytes, length, bytes.length - length, null);
          if (count === 0) return bytes.subarray(0, length);
          length += count;
        }
        throw new Error();
      } finally {
        closeSync(fd);
      }
    },
    readLink: (field) => readlinkSync(path(field)),
    close: () => closeSync(directory),
  };
}

const MAX_WINDOWS_OBSERVER_INPUT = 256 * 1024;
const MAX_WINDOWS_OBSERVER_OUTPUT = 4 * 1024 * 1024;

const windowsAbsolutePath = (path) => nonempty(path) && win32.parse(path).root.length > 1 && win32.isAbsolute(path);

/** @type {ManualProcessOps} */
const nativeManualProcessOps = {
  run(tool, args, input) {
    if (tool === 'ps' || tool === 'lsof') {
      return spawnSync(tool === 'ps' ? '/bin/ps' : '/usr/sbin/lsof', args, {
        encoding: 'utf8', timeout: 5_000, maxBuffer: 8 * 1024 * 1024, env: { LC_ALL: 'C', TZ: 'UTC' },
      });
    }
    return spawnSync(tool, args, {
      input, encoding: 'utf8', timeout: 5_000, maxBuffer: MAX_WINDOWS_OBSERVER_OUTPUT, windowsHide: true,
    });
  },
  openProcess: openLinuxProcess,
  get socket() {
    return process.env.HC_TERMINAL_SOCKET;
  },
  accountHome: () => userInfo().homedir,
  resolveWindowsPath(path, kind) {
    if (!windowsAbsolutePath(path)) throw new Error();
    const physical = realpathSync.native(path);
    const entry = lstatSync(physical);
    if (kind === 'directory' ? !entry.isDirectory() : !entry.isFile()) throw new Error();
    if (kind === 'file') accessSync(physical, constants.X_OK);
    return physical;
  },
};

/** @param {HerdrCommand} hc */
async function terminalHolders(hc) {
  const reply = await hc(['server', 'status', '--json']);
  if (reply.code !== 0 || reply.stderr !== '') throw new Error();
  const holders = JSON.parse(reply.stdout)?.holders;
  if (!Array.isArray(holders) || !holders.length) throw new Error();
  const entries = holders.map((holder) => ({ pid: holder?.pid, instance: holder?.instance }));
  const pids = entries.map(({ pid }) => pid);
  if (!pids.every(positiveNumber) || new Set(pids).size !== pids.length) throw new Error();
  return entries;
}

/** @param {HerdrCommand} hc @returns {Promise<PosixHolder[]>} */
async function posixHolders(hc) {
  const holders = await terminalHolders(hc);
  const instances = holders.map(({ instance }) => instance);
  if (!instances.every(nonempty) || new Set(instances).size !== instances.length) throw new Error();
  return holders.sort((left, right) => left.pid - right.pid);
}

const WINDOWS_MANUAL_PROBE = String.raw`
from contextlib import ExitStack
import ctypes
from ctypes import wintypes
import importlib.machinery
import importlib.util
import json
import math
import ntpath
import os
from pathlib import Path
import sys

# The metadata snapshot has no argv, environment or directory data.
class ProcessEntry(ctypes.Structure):
    _fields_ = [
        ('size', wintypes.DWORD), ('usage', wintypes.DWORD), ('pid', wintypes.DWORD),
        ('heap', ctypes.c_size_t), ('module', wintypes.DWORD), ('threads', wintypes.DWORD),
        ('parent', wintypes.DWORD), ('priority', wintypes.LONG), ('flags', wintypes.DWORD),
        ('image', wintypes.WCHAR * 260),
    ]


def close_handle(close, handle):
    if not close(handle):
        raise OSError()


def process_table():
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    snapshot = kernel.CreateToolhelp32Snapshot
    snapshot.argtypes = (wintypes.DWORD, wintypes.DWORD)
    snapshot.restype = wintypes.HANDLE
    first = kernel.Process32FirstW
    next_entry = kernel.Process32NextW
    for enumerate_entry in (first, next_entry):
        enumerate_entry.argtypes = (wintypes.HANDLE, ctypes.POINTER(ProcessEntry))
        enumerate_entry.restype = wintypes.BOOL
    close = kernel.CloseHandle
    close.argtypes = (wintypes.HANDLE,)
    close.restype = wintypes.BOOL

    handle = snapshot(0x00000002, 0)  # TH32CS_SNAPPROCESS
    if handle == ctypes.c_void_p(-1).value:
        raise OSError()
    try:
        entry = ProcessEntry()
        entry.size = ctypes.sizeof(entry)
        row = first(handle, ctypes.byref(entry))
        table = {}
        while row:
            if entry.pid in table:
                raise OSError()
            table[entry.pid] = (entry.parent, entry.image)
            row = next_entry(handle, ctypes.byref(entry))
        if not table or ctypes.get_last_error() != 18:  # ERROR_NO_MORE_FILES
            raise OSError()
        return table
    finally:
        close_handle(close, handle)


HERDR_PROMPT = "$global:__hc_prompt = $function:prompt; function global:prompt { $p = & $global:__hc_prompt; $l = $ExecutionContext.SessionState.Path.CurrentLocation; if ($l.Provider.Name -eq 'FileSystem') { try { [Environment]::CurrentDirectory = $l.ProviderPath } catch {} }; $p }"
POWERSHELL = {'powershell.exe', 'pwsh.exe'}


def idle_shell(image, argv):
    if not argv or ntpath.basename(argv[0]).casefold() != image:
        return False
    if image == 'cmd.exe':
        return len(argv) == 1
    if len(argv) == 4 and argv[1:3] == ['-NoExit', '-Command'] and argv[3] == HERDR_PROMPT:
        return True
    flags = [arg.casefold() for arg in argv[1:]]
    return len(set(flags)) == len(flags) and set(flags) <= {'-nologo', '-noprofile', '-noexit'}


def load_psutil():
    if sys.platform != 'win32' or ctypes.sizeof(ctypes.c_void_p) != 8:
        raise OSError()
    executable = Path(sys.executable)
    if (not executable.is_absolute() or executable.resolve() != executable
            or executable.parent.name.casefold() != 'scripts' or not executable.is_file()):
        raise OSError()
    root = executable.parent.parent
    config = root / 'pyvenv.cfg'
    site = root / 'Lib' / 'site-packages'
    package = site / 'psutil'
    initializer = package / '__init__.py'
    if (config.resolve() != config or not config.is_file()
            or site.resolve() != site or not site.is_dir()
            or package.resolve() != package or not package.is_dir()
            or initializer.resolve() != initializer or not initializer.is_file()):
        raise OSError()
    # A redirected package entry could load code outside the verified package.
    directories = [package]
    while directories:
        for entry in directories.pop().iterdir():
            if entry.resolve(strict=True) != entry:
                raise OSError()
            if entry.is_dir():
                directories.append(entry)
            elif not entry.is_file():
                raise OSError()
    spec = importlib.machinery.PathFinder.find_spec('psutil', [str(site)])
    if (spec is None or spec.origin is None or Path(spec.origin).resolve() != initializer
            or spec.submodule_search_locations is None
            or list(spec.submodule_search_locations) != [str(package)]):
        raise OSError()
    module = importlib.util.module_from_spec(spec)
    sys.modules['psutil'] = module
    exec(compile(initializer.read_bytes(), str(initializer), 'exec'), module.__dict__)
    if module.__version__ != '7.2.2':
        raise OSError()
    return module


PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
SYNCHRONIZE = 0x100000
WAIT_TIMEOUT = 0x102
UNIX_EPOCH_FILETIME = 116_444_736_000_000_000


def observe():
    psutil = load_psutil()

    request = json.load(sys.stdin)
    holders = set(request['holders'])
    terminals = request['terminals']
    socket = os.environ['HC_TERMINAL_SOCKET']
    if not socket:
        raise OSError()

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    open_process = kernel.OpenProcess
    open_process.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    open_process.restype = wintypes.HANDLE
    get_times = kernel.GetProcessTimes
    get_times.argtypes = (wintypes.HANDLE,) + (ctypes.POINTER(wintypes.FILETIME),) * 4
    get_times.restype = wintypes.BOOL
    wait = kernel.WaitForSingleObject
    wait.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    wait.restype = wintypes.DWORD
    close = kernel.CloseHandle
    close.argtypes = (wintypes.HANDLE,)
    close.restype = wintypes.BOOL

    def live_creation(handle):
        created, exited, kernel_time, user_time = (wintypes.FILETIME() for _ in range(4))
        if not get_times(handle, ctypes.byref(created), ctypes.byref(exited),
                         ctypes.byref(kernel_time), ctypes.byref(user_time)):
            raise OSError()
        ticks = (created.dwHighDateTime << 32 | created.dwLowDateTime) - UNIX_EPOCH_FILETIME
        if ticks <= 0 or wait(handle, 0) != WAIT_TIMEOUT:
            raise OSError()
        return ticks

    def scoped(table):
        children = {}
        for pid, (parent, _) in table.items():
            if pid:
                children.setdefault(parent, []).append(pid)
        rows = {}
        creators = {}
        holder_rows = {}
        counts = {}
        for terminal in terminals:
            root = terminal['pid']
            creator, _ = table[root]
            if creator not in holders or creator not in table or not table[creator][1]:
                raise OSError()
            creators[root] = creator
            holder_rows[creator] = table[creator]
            pending = [root]
            counts[root] = 0
            while pending:
                pid = pending.pop()
                if pid in rows:
                    raise OSError()
                parent, image = table[pid]
                if not image:
                    raise OSError()
                rows[pid] = {'rootPid': root, 'pid': pid, 'ppid': parent, 'image': image}
                counts[root] += 1
                pending.extend(children.get(pid, []))
        if holder_rows.keys() & rows.keys():
            raise OSError()
        return rows, creators, holder_rows, counts

    def confirmed_creation(pid):
        ticks = live_creation(handles[pid])
        if ticks != creation[pid]:
            raise OSError()
        return ticks

    def confirmed_process(pid):
        # psutil caches create_time per Process instance. Compare a fresh value at epoch float precision.
        process = psutil.Process(pid)
        started = process.create_time()
        epoch = confirmed_creation(pid) / 10_000_000
        if not math.isfinite(started) or started <= 0 or abs(started - epoch) > math.ulp(epoch):
            raise OSError()
        return process, started

    def checked(pid, read, creator=None):
        if creator is not None:
            confirmed_creation(creator)
        process, _ = confirmed_process(pid)
        result = read(process)
        confirmed_process(pid)
        if creator is not None:
            confirmed_creation(creator)
        return result

    def activity(rows, creators, counts, epochs):
        roots = []
        idle = set()
        for terminal in terminals:
            pid = terminal['pid']
            creator = creators[pid]
            env = checked(pid, psutil.Process.environ, creator)
            if env.get('HC_TERMINAL_ID') != terminal['address'] or env.get('HC_TERMINAL_SOCKET') != socket:
                raise OSError()
            image = rows[pid]['image'].casefold()
            if counts[pid] == 1 and (image == 'cmd.exe' or image in POWERSHELL):
                if idle_shell(image, checked(pid, psutil.Process.cmdline)):
                    idle.add(pid)
            roots.append({'pid': pid, 'creatorPid': creator, 'creatorBirth': epochs[creator],
                          'verified': True, 'idle': pid in idle})
        directories = [{'pid': pid, 'path': checked(pid, psutil.Process.cwd)}
                       for pid in sorted(rows) if pid not in idle]
        return roots, directories

    selected = scoped(process_table())
    rows, creators, holder_rows, counts = selected
    with ExitStack() as held:
        # Holding each handle keeps its numerical PID bound to the same process object.
        handles = {}
        for pid in sorted(rows.keys() | holder_rows.keys()):
            handle = open_process(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, False, pid)
            if not handle:
                raise OSError()
            held.callback(close_handle, close, handle)
            handles[pid] = handle
        creation = {pid: live_creation(handle) for pid, handle in handles.items()}

        if scoped(process_table()) != selected:
            raise OSError()
        if any(creation[row['ppid']] > creation[pid] for pid, row in rows.items()):
            raise OSError()
        epochs = {pid: confirmed_process(pid)[1] for pid in handles}
        roots, directories = activity(rows, creators, counts, epochs)
        if activity(rows, creators, counts, epochs) != (roots, directories) or scoped(process_table()) != selected:
            raise OSError()
        for pid in handles:
            confirmed_creation(pid)
        sample = [dict(rows[pid], birth=epochs[pid], image=rows[pid]['image'].casefold()) for pid in sorted(rows)]
        return {'before': sample, 'after': sample, 'roots': roots, 'directories': directories}


try:
    print(json.dumps(observe(), allow_nan=False, separators=(',', ':')))
except Exception:
    sys.exit(1)
`;

const windowsBirth = (value) => Number.isFinite(value) && value > 0;

// Require a complete tree for each observed root and exactly one directory per active process.
function readWindowsActivity(stdout, terminals, holders) {
  if (typeof stdout !== 'string' || Buffer.byteLength(stdout) > MAX_WINDOWS_OBSERVER_OUTPUT) throw new Error();
  const raw = JSON.parse(stdout);
  if (!hasKeys(raw, 'after,before,directories,roots')) throw new Error();
  const { before, after, roots, directories } = raw;
  if (![before, after, roots, directories].every(Array.isArray) || !isDeepStrictEqual(before, after)) throw new Error();
  const expected = new Set(terminals.map(({ pid }) => pid));
  if (roots.length !== expected.size || expected.size !== terminals.length) throw new Error();
  const rows = new Map();
  for (const row of before) {
    if (!hasKeys(row, 'birth,image,pid,ppid,rootPid') || !positiveNumber(row.pid) || !positiveNumber(row.ppid)
      || !expected.has(row.rootPid) || !windowsBirth(row.birth) || !nonempty(row.image) || rows.has(row.pid)) throw new Error();
    rows.set(row.pid, row);
  }
  const idle = new Set();
  const rootPids = new Set();
  for (const root of roots) {
    if (!hasKeys(root, 'creatorBirth,creatorPid,idle,pid,verified') || !expected.has(root.pid) || rootPids.has(root.pid)
      || root.verified !== true || typeof root.idle !== 'boolean' || !holders.includes(root.creatorPid)
      || rows.has(root.creatorPid) || !windowsBirth(root.creatorBirth)) throw new Error();
    const row = rows.get(root.pid);
    if (row?.rootPid !== root.pid || row.ppid !== root.creatorPid || root.creatorBirth > row.birth) throw new Error();
    if (root.idle) {
      if (!['cmd.exe', 'powershell.exe', 'pwsh.exe'].includes(row.image.toLowerCase())) throw new Error();
      idle.add(root.pid);
    }
    rootPids.add(root.pid);
  }

  const children = new Map();
  for (const row of rows.values()) {
    const { pid, ppid, rootPid, birth } = row;
    if (pid === rootPid) continue;
    const parent = rows.get(ppid);
    if (idle.has(rootPid) || parent?.rootPid !== rootPid || parent.birth > birth) throw new Error();
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  const pending = [...rootPids];
  let reachable = 0;
  while (pending.length) {
    const pid = pending.pop();
    reachable += 1;
    for (const child of children.get(pid) ?? []) pending.push(child);
  }
  if (reachable !== rows.size || directories.length !== rows.size - idle.size) throw new Error();

  const workingDirectories = new Map();
  for (const directory of directories) {
    if (!hasKeys(directory, 'path,pid') || !rows.has(directory.pid) || idle.has(directory.pid)
      || workingDirectories.has(directory.pid) || !windowsAbsolutePath(directory.path)) throw new Error();
    workingDirectories.set(directory.pid, directory.path);
  }
  return { rows, idle, workingDirectories };
}

/** @param {ManualProcessOps} ops @param {ManualTerminal[]} terminals @param {string[]} folders @param {number[]} holders */
function windowsManualWorktreeHolder(ops, terminals, folders, holders) {
  const { accountHome, resolveWindowsPath } = ops;
  if (!accountHome || !resolveWindowsPath) throw new Error();
  const canonical = (path, kind) => {
    if (!windowsAbsolutePath(path)) throw new Error();
    const physical = resolveWindowsPath(path, kind);
    if (!windowsAbsolutePath(physical)) throw new Error();
    return physical;
  };
  const home = canonical(accountHome(), 'directory');
  const expected = win32.join(home, '.local', 'share', 'fabraik', 'root-observer', 'Scripts', 'python.exe');
  const interpreter = canonical(expected, 'file');
  if (!sameFolder(interpreter, expected, 'win32')) throw new Error();

  if (terminals.some(({ address, pid }) => !LOCAL_HERDR_TERMINAL.test(address) || !positiveNumber(pid))
    || new Set(terminals.map(({ pid }) => pid)).size !== terminals.length) throw new Error();
  const input = JSON.stringify({ holders, terminals: terminals.map(({ address, pid }) => ({ address, pid })) });
  if (Buffer.byteLength(input) > MAX_WINDOWS_OBSERVER_INPUT) throw new Error();
  const { status, stdout, stderr } = ops.run(interpreter, ['-I', '-B', '-S', '-c', WINDOWS_MANUAL_PROBE], input);
  if (status !== 0 || stderr !== '') throw new Error();

  const { rows, idle, workingDirectories } = readWindowsActivity(stdout, terminals, holders);
  const registered = folders.map((folder) => canonical(folder, 'directory'));
  const inside = (path) => registered.some((folder) => insideFolder(path, folder));
  const active = new Set();
  for (const [pid, path] of workingDirectories) {
    if (inside(canonical(path, 'directory'))) active.add(rows.get(pid).rootPid);
  }
  return terminals.find(({ pid, cwd }) => !idle.has(pid) && (active.has(pid) || inside(launchFolder(cwd, (path) => canonical(path, 'directory'), win32))))?.address;
}

const MANUAL_PS_FIELDS = ['pid=', 'ppid=', 'pgid=', 'tpgid=', 'tty=', 'lstart='];
const PS_BIRTH = /^[A-Z][a-z]{2} [A-Z][a-z]{2} +[0-9]{1,2} [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}$/;
// eslint-disable-next-line no-control-regex -- lsof paths with control characters or backslash escapes are ambiguous
const PRINTED_PATH_ESCAPE = /[\\\x00-\x1f\x7f]/u;

function manualDirectory(path) {
  if (!posixPath.isAbsolute(path)) throw new Error();
  const canonical = realpathSync(path);
  if (!lstatSync(canonical).isDirectory()) throw new Error();
  return canonical;
}

// A deleted launch folder, such as a removed job worktree, is judged by its nearest existing ancestor with the
// missing part kept; any other resolution error still refuses.
function launchFolder(path, resolve, paths) {
  const missing = [];
  for (let folder = path; ; folder = paths.dirname(folder)) {
    try {
      return paths.join(resolve(folder), ...missing);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT' || paths.dirname(folder) === folder) throw error;
      // A dangling link or junction still exists as an entry, so it is no missing folder.
      if (lstatSync(paths.join(paths.dirname(folder), paths.basename(folder)), { throwIfNoEntry: false })) throw error;
      missing.unshift(paths.basename(folder));
    }
  }
}

const hasControllingTerminal = ({ tty }) => !/^\?+$/.test(tty);
const byNativePid = (left, right) => Number(left.pid) - Number(right.pid);

/** @param {{ ops: ManualProcessOps, terminals: PosixTerminal[], holders: PosixHolder[], coordinatorPid: number, platform: NodeJS.Platform }} options */
function posixScope({ ops, terminals, holders, coordinatorPid, platform }) {
  const { status, stdout, stderr } = ops.run('ps', ['-ww', '-A', ...MANUAL_PS_FIELDS.flatMap((field) => ['-o', field])]);
  // The last column is process birth here, and opaque argv in the shared closeout parser.
  const rows = status === 0 && stderr === '' ? parsePs(stdout) : null;
  if (!rows?.length) throw new Error();
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  if (byPid.size !== rows.length) throw new Error();
  const birth = (row) => {
    if (!row || !positiveNumber(Number(row.pid)) || !PS_BIRTH.test(row.args)) throw new Error();
    const time = Date.parse(`${row.args} GMT`);
    if (!Number.isFinite(time)) throw new Error();
    return time;
  };

  const parents = holders.map(({ pid }) => {
    const row = byPid.get(String(pid));
    birth(row);
    return /** @type {NonNullable<typeof row>} */ (row);
  });
  const parentPids = new Set(parents.map(({ pid }) => pid));
  const roots = rows.filter((row) => parentPids.has(row.ppid) && row.pid === row.pgid && hasControllingTerminal(row)).sort(byNativePid);
  if (!isDeepStrictEqual(roots.map(({ pid }) => Number(pid)), terminals.map(({ pid }) => pid))) throw new Error();

  const ttys = new Set();
  const groups = roots.map((terminal) => {
    if (birth(terminal) < birth(byPid.get(terminal.ppid))
      || !positiveNumber(Number(terminal.tpgid)) || ttys.has(terminal.tty)) throw new Error();
    ttys.add(terminal.tty);
    const members = rows.filter(({ tty, pgid }) => tty === terminal.tty && pgid === terminal.tpgid).sort(byNativePid);
    if (!members.length || members.some((member) => member.tpgid !== terminal.tpgid || birth(member) < birth(terminal))) throw new Error();
    return { terminal, members };
  });
  const chain = [];
  if (platform === 'darwin') {
    const seen = new Set();
    let pid = String(ops.callerPid ?? process.pid);
    while (pid !== String(coordinatorPid)) {
      const row = byPid.get(pid);
      if (!row || seen.has(pid) || birth(row) < birth(byPid.get(row.ppid))) throw new Error();
      seen.add(pid);
      chain.push(row);
      pid = row.ppid;
    }
  }
  return { parents, groups, chain };
}

/** @typedef {ReturnType<typeof posixScope>} PosixScope */
/** @typedef {PosixScope['parents'][number]} NativeProcessRow */

/** @param {ProcessHandle} handle @param {NativeProcessRow} row @param {boolean} mayExit */
function linuxGeneration(handle, row, mayExit) {
  const stat = handle.readFile('stat', 16 * 1024).toString('utf8');
  const end = stat.lastIndexOf(') ');
  if (!stat.startsWith(`${row.pid} (`) || end < row.pid.length + 2) throw new Error();
  const fields = stat.slice(end + 2).trimEnd().split(' ');
  const [state, ppid, pgid, session, device, tpgid] = fields;
  const start = Number(fields[19]);
  // An unreaped single-threaded member keeps its stat identity but has no cwd and nothing left running.
  const exited = state === 'Z';
  if (!state || /[Xx]/.test(state) || (exited && (!mayExit || fields[17] !== '1')) || ppid !== row.ppid || pgid !== row.pgid || tpgid !== row.tpgid
    || !positiveNumber(Number(session)) || !Number.isSafeInteger(Number(device)) || !positiveNumber(start)) throw new Error();
  return { start, session, device, exited };
}

/** @param {ProcessHandle} handle @param {string} field */
function linuxProcessFields(handle, field) {
  const bytes = handle.readFile(field, 1024 * 1024);
  if (bytes.length === 0 || bytes.at(-1) !== 0) throw new Error();
  return bytes.subarray(0, -1).toString('utf8').split('\0');
}

/** @param {ManualProcessOps} ops @param {string[]} pids @param {'ucomm=' | 'args='} field */
function darwinProcessValues(ops, pids, field) {
  const { status, stdout, stderr } = ops.run('ps', ['-ww', '-p', pids.join(','), '-o', 'pid=', '-o', field]);
  if (status !== 0 || stderr !== '') throw new Error();
  const expected = new Set(pids);
  const values = new Map();
  for (const line of stdout.replace(/\n$/, '').split('\n')) {
    const row = /^ *(\d+) +(.+)$/.exec(line);
    if (!row || !expected.delete(row[1])) throw new Error();
    values.set(row[1], row[2]);
  }
  if (expected.size) throw new Error();
  return values;
}

/** @param {ManualProcessOps} ops @param {string[]} pids @param {string[]} folders */
function darwinForegroundDirectories(ops, pids, folders) {
  const { status, stdout, stderr } = ops.run('lsof', ['-nP', '-a', '-p', pids.join(','), '-d', 'cwd', '-Fpcfn']);
  const warnings = classifyLsofStderr(stderr);
  // lsof also exits 1 when it prints a mount warning alongside usable results.
  const processes = status === 0 || (status === 1 && warnings.mounts?.length) ? parseLsof(stdout) : null;
  if (!processes || !warnings.mounts) throw new Error();
  const expected = new Set(pids);
  const directories = new Map();
  const relevant = [...folders];
  for (const { pid, files } of processes) {
    const [cwd] = files;
    if (!expected.delete(pid) || files.length !== 1 || cwd.fd !== 'cwd'
      || !nonempty(cwd.name) || PRINTED_PATH_ESCAPE.test(cwd.name)) throw new Error();
    const directory = manualDirectory(cwd.name);
    directories.set(pid, directory);
    relevant.push(cwd.name, directory);
  }
  if (expected.size || warnings.mounts.some((mount) => !posixPath.isAbsolute(mount) || PRINTED_PATH_ESCAPE.test(mount)
    || relevant.some((path) => pathRelation(posixPath.normalize(mount), path) !== 'unrelated'))) throw new Error();
  return directories;
}

/** @param {PosixScope} scope @param {Map<string, ProcessHandle>} handles */
function linuxScopeGenerations(scope, handles) {
  const rows = new Map([...scope.parents, ...scope.groups.flatMap(({ terminal, members }) => [terminal, ...members])].map((row) => [row.pid, row]));
  const generations = new Map();
  const fixed = new Set([...scope.parents, ...scope.groups.map(({ terminal }) => terminal)].map(({ pid }) => pid));
  for (const [pid, row] of rows) {
    const handle = handles.get(pid);
    if (!handle) throw new Error();
    generations.set(pid, linuxGeneration(handle, row, !fixed.has(pid)));
  }
  for (const { terminal, members } of scope.groups) {
    const root = generations.get(terminal.pid);
    if (root.session !== terminal.pid || Number(root.device) === 0 || generations.get(terminal.ppid).start > root.start
      || members.every(({ pid }) => generations.get(pid).exited)
      || members.some(({ pid }) => {
        const member = generations.get(pid);
        return member.session !== root.session || member.device !== root.device || member.start < root.start;
      })) throw new Error();
  }
  return generations;
}

/** @param {{ ops: ManualProcessOps, terminals: PosixTerminal[], folders: string[], platform: NodeJS.Platform, coordinatorPid: number, scope: PosixScope, currentScope: () => PosixScope, enterStage: (stage: string) => void }} options */
function posixManualWorktreeHolder({ ops, terminals, folders, platform, coordinatorPid, scope, currentScope, enterStage }) {
  const linux = platform === 'linux';
  const groups = scope.groups.filter(({ terminal }) => Number(terminal.pid) !== coordinatorPid);
  enterStage('working directories');
  const canonicalFolders = groups.length ? folders.map(manualDirectory) : [];
  const inWorktree = (path) => canonicalFolders.some((folder) => beneath(path, folder));
  const verifyScope = () => {
    if (!isDeepStrictEqual(scope, currentScope())) throw new Error();
  };
  /** @type {Map<string, ProcessHandle>} */
  const handles = new Map();
  /** @type {Set<string>} */
  const exited = new Set();
  const live = (members) => members.filter(({ pid }) => !exited.has(pid));
  const handle = (pid) => {
    const process = handles.get(pid);
    if (!process) throw new Error();
    return process;
  };
  const sample = () => {
    if (linux) {
      enterStage('terminal markers');
      const socket = ops.socket;
      if (!nonempty(socket)) throw new Error();
      for (const { address, pid } of terminals) {
        const markers = linuxProcessFields(handle(String(pid)), 'environ');
        for (const [key, value] of [['HC_TERMINAL_ID', address], ['HC_TERMINAL_SOCKET', socket]]) {
          const matched = markers.filter((entry) => entry.startsWith(`${key}=`));
          if (matched.length !== 1 || matched[0] !== `${key}=${value}`) throw new Error();
        }
      }
    }
    const idle = new Set();
    const possibleShells = groups.flatMap(({ terminal, members }) => {
      const running = live(members);
      return terminal.pid === terminal.tpgid && running.length === 1 && running[0].pid === terminal.pid ? [terminal.pid] : [];
    });
    if (possibleShells.length) {
      enterStage('shell detection');
      if (!linux) verifyScope();
      const images = linux
        ? new Map(possibleShells.map((pid) => [pid, posixPath.basename(handle(pid).readLink('exe'))]))
        : darwinProcessValues(ops, possibleShells, 'ucomm=');
      const shells = possibleShells.filter((pid) => INTERACTIVE_SHELLS.has(images.get(pid)));
      if (!linux && shells.length) verifyScope();
      const args = !linux && shells.length ? darwinProcessValues(ops, shells, 'args=') : new Map();
      for (const pid of shells) {
        const argv = linux ? linuxProcessFields(handle(pid), 'cmdline') : args.get(pid).split(' ');
        if (!argv[0]) throw new Error();
        if ((linux || argv.every((arg) => arg && !/\s|\\/u.test(arg)))
          && isIdleInteractiveShell(images.get(pid), argv, platform)) idle.add(pid);
      }
    }
    const active = groups.filter(({ terminal }) => !idle.has(terminal.pid));
    const pids = active.flatMap(({ members }) => live(members).map(({ pid }) => pid));
    enterStage('working directories');
    if (!linux && pids.length) verifyScope();
    const directories = linux
      ? new Map(pids.map((pid) => [pid, manualDirectory(handle(pid).readLink('cwd'))]))
      : pids.length ? darwinForegroundDirectories(ops, pids, [...folders, ...canonicalFolders]) : new Map();
    const launches = new Map();
    for (const { terminal, members } of active) {
      if (!live(members).some(({ pid }) => inWorktree(directories.get(pid)))) {
        const launch = terminals.find(({ pid }) => String(pid) === terminal.pid);
        if (!launch) throw new Error();
        launches.set(terminal.pid, launchFolder(launch.cwd, manualDirectory, posixPath));
      }
    }
    return { idle, directories, launches };
  };

  try {
    enterStage('process identity');
    if (linux) {
      const { openProcess } = ops;
      if (!openProcess) throw new Error();
      const pids = new Set([...scope.parents, ...scope.groups.flatMap(({ terminal, members }) => [terminal, ...members])].map(({ pid }) => pid));
      for (const pid of pids) handles.set(pid, openProcess(Number(pid)));
    } else {
      verifyScope();
    }
    const generations = linux ? linuxScopeGenerations(scope, handles) : undefined;
    for (const [pid, generation] of generations ?? []) if (generation.exited) exited.add(pid);
    const verify = () => {
      enterStage('process recheck');
      verifyScope();
      if (linux && !isDeepStrictEqual(generations, linuxScopeGenerations(scope, handles))) throw new Error();
    };
    const first = sample();
    verify();
    const second = sample();
    verify();
    enterStage('sample comparison');
    if (!isDeepStrictEqual(first, second)) throw new Error();
    const holder = groups.find(({ terminal, members }) => !second.idle.has(terminal.pid)
      && (live(members).some(({ pid }) => inWorktree(second.directories.get(pid))) || inWorktree(second.launches.get(terminal.pid))));
    return holder && terminals.find(({ pid }) => String(pid) === holder.terminal.pid)?.address;
  } finally {
    for (const process of handles.values()) process.close();
  }
}

// Unlike cap accounting, a blocked or stopped-but-running job still uses its project.
/** @param {{ hc: HerdrCommand, space: string, worktrees: Map<number, string>, platform: NodeJS.Platform, coordinator?: { address: string, pid: number, createdMs: number } }} options */
async function rootJobActivity({ hc, space, worktrees, platform, coordinator }) {
  const index = (rows) => {
    const terminals = new Map();
    for (const row of rows) {
      const { address, state, cwd } = row ?? {};
      if (!nonempty(address) || !['live', 'finished'].includes(state) || !nonempty(cwd) || terminals.has(address)) {
        throw new Error('hc ls returned an unreadable or conflicting terminal identity');
      }
      terminals.set(address, row);
    }
    return terminals;
  };
  const projectJobs = index(await jobTerminals(hc, ['fabraik.role=job', `fabraik.space=${space}`], true));
  const liveTerminals = index(await jobTerminals(hc, []));
  const folders = [...worktrees.values()];
  for (const [address, { state, cwd }] of projectJobs) {
    const listed = liveTerminals.get(address);
    if (state === 'live' ? listed?.state !== 'live' || !sameFolder(listed.cwd, cwd, platform) : listed?.state === 'live') {
      throw new Error(`hc ls disagreed about project job ${address}`);
    }
  }

  let running;
  /** @type {ManualTerminal[]} */
  const manual = [];
  /** @type {PosixTerminal[]} */
  const local = [];
  const candidates = new Map(projectJobs);
  if (folders.length > 0 && coordinator) {
    for (const [address, row] of liveTerminals) {
      if (row.state === 'live' && LOCAL_HERDR_TERMINAL.test(address)) candidates.set(address, row);
    }
  }
  for (const [address, { state, cwd }] of candidates) {
    const live = isLive(address, state);
    const job = projectJobs.has(address);
    const observed = await readRecord(hc, address, 'verify the terminal identity and activity', (record) => {
      if (record.address !== address || record.state !== state || !nonempty(record.cwd) || !sameFolder(record.cwd, cwd, platform)
        || (job && (record.labels?.['fabraik.role'] !== 'job' || record.labels['fabraik.space'] !== space))) throw new Error();
      if (!live) return false;
      if (job) {
        const { running } = interpretTerminal(record, true);
        if (platform === 'win32') {
          const shell = ['powershell', 'pwsh', 'cmd'].includes(win32.basename(record.argv[0]).toLowerCase().replace(/\.exe$/, ''));
          const nativeObservation = folders.length > 0 && LOCAL_HERDR_TERMINAL.test(address);
          const managed = ['claude', 'codex'].includes(record.foreground.name) || ['claude', 'codex'].includes(record.status?.app);
          if (running && (!shell || !nativeObservation || managed)) return true;
          // The job wrapper can be its own cached foreground while it waits for its runtime.
          const { argv } = record.foreground;
          if (isLaunchCommand(record.argv, 'launch-job') && Array.isArray(argv) && nonempty(argv[0])
            && argv.every((arg) => typeof arg === 'string') && isLaunchCommand(argv, 'launch-job')) return true;
        } else if (running && !INTERACTIVE_SHELLS.has(interactiveShellName(record.argv[0], platform))) {
          return true;
        }
      }
      if (coordinator && folders.length > 0 && LOCAL_HERDR_TERMINAL.test(address)) {
        if (address === coordinator.address) {
          if (record.pid !== coordinator.pid || record.created_ms !== coordinator.createdMs) throw new Error();
        }
        if (platform === 'win32') {
          if (address !== coordinator.address) {
            if (!positiveNumber(record.pid) || !windowsAbsolutePath(cwd)) throw new Error();
            manual.push({ address, cwd, pid: record.pid });
          }
        } else {
          const { pid, created_ms: createdMs, reason = null } = record;
          if (!positiveNumber(pid) || !positiveNumber(createdMs) || !posixPath.isAbsolute(cwd)
            || (reason !== null && typeof reason !== 'string')) throw new Error();
          local.push({ address, pid, cwd, createdMs, reason });
        }
      }
      return false;
    });
    if (observed) running ??= address;
  }
  local.sort(byNativePid);
  return { running, retained: projectJobs.keys().next().value, manual, local };
}

// The caller has preflighted root ownership, operations, collisions, delivery artifacts and activation at these refs.
// A home updating the project at `root` passes its own root as `coordinatorRoot`, whose space holds the sole Coordinator.
/** @param {{ root: string, coordinatorRoot?: string, herdrApp: HerdrCommand, hc: HerdrCommand, parent?: string, capLock: <T>(work: () => Promise<T>) => Promise<T>, git: (args: string[]) => string, print: (line: string) => void, platform?: NodeJS.Platform, localOid: string, fetchedOid: string, manualProcessOps?: ManualProcessOps, enrolledProjects?: () => { name: string, root: string }[] }} options */
export async function followMain({ root, coordinatorRoot = root, herdrApp, hc, parent, capLock, git, print, platform = process.platform, localOid, fetchedOid, manualProcessOps = nativeManualProcessOps, enrolledProjects = () => [] }) {
  const report = (code, line) => {
    print(oneLine(line).slice(0, 300));
    return code;
  };
  if (!parent) return report(1, 'Root update unavailable: HC_TERMINAL_ID names no coordinator terminal.');
  // Always a constant label, never an error's text, so no process detail reaches the report.
  let stage = 'job inventory';
  const terminalUnavailable = () => report(1, `Root update unavailable: terminal worktree activity could not be verified (stage: ${stage}).`);
  const inventoryFailure = 'Root update unavailable: the local Herdr project space could not be verified.';
  try {
    const { space, code } = await projectSpace({ root, herdrApp, platform, inventoryFailure, print: (line) => report(1, line) });
    if (code !== undefined) return code;
    if (!space) return report(1, 'Root update unavailable: no local Herdr space identifies the project root.');
    // A start must wait until the job inventory and the Git write are both settled.
    return await capLock(async () => {
      // The early managed check can reuse the Coordinator detail. The final observation reads fresh records.
      const details = new Map();
      /** @type {HerdrCommand} */
      const observe = (args) => {
        if (args[0] !== 'get') return hc(args);
        const address = args[1];
        if (!details.has(address)) details.set(address, hc(args));
        return details.get(address);
      };
      const sole = await soleCoordinator({ root, coordinatorRoot, herdrApp, hc: observe, space: space.id, parent, platform }).catch(() => undefined);
      if (!sole) return report(1, 'Root update unavailable: the sole Coordinator could not be verified for this terminal.');
      const { coordinator } = sole;
      const worktrees = registeredWorktrees(root, git, platform);
      const initial = await rootJobActivity({ hc: observe, space: space.id, worktrees, platform }).catch(() => undefined);
      if (!initial) return terminalUnavailable();
      // A coordinated project's jobs carry that project's space, so they hold this root through their own inventory.
      let projectRunning;
      let projectRetained;
      const seenSpaces = new Set([space.id]);
      for (const project of enrolledProjects()) {
        const { space: projectSpaceOf, code: projectCode } = await projectSpace({ root: project.root, herdrApp, platform, inventoryFailure, print: (line) => report(1, line) });
        if (projectCode !== undefined) return projectCode;
        if (!projectSpaceOf) continue;
        if (seenSpaces.has(projectSpaceOf.id)) return report(1, inventoryFailure);
        seenSpaces.add(projectSpaceOf.id);
        const activity = await rootJobActivity({ hc: observe, space: projectSpaceOf.id, worktrees: new Map(), platform }).catch(() => undefined);
        if (!activity) return terminalUnavailable();
        if (activity.running && !projectRunning) projectRunning = { name: project.name, address: activity.running };
        projectRetained ??= activity.retained;
      }
      const { running } = initial;
      const retained = initial.retained ?? projectRetained;
      const read = (...args) => git(args).trim();
      const hold = (reason) => report(7, `Root update held: ${reason}`);
      const holdTerminal = (address) => hold(`a live job or worktree holder is running in terminal ${address}.`);
      const main = 'refs/heads/main';
      const recordedRefsMatch = () => read('rev-parse', '--verify', main) === localOid
        && read('rev-parse', '--verify', 'refs/remotes/origin/main') === fetchedOid;
      const status = () => read('status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none');
      const onMain = () => {
        try {
          return read('symbolic-ref', '--quiet', '--no-recurse', 'HEAD') === main;
        } catch (error) {
          if (/** @type {{ status?: number }} */ (error).status !== 1) throw error;
          return false;
        }
      };
      if (!sameFolder(git(['rev-parse', '--show-toplevel']).replace(/\r?\n$/, ''), root, platform)) {
        throw new Error('the checkout does not match the canonical project root');
      }
      if (!onMain()) return hold('the root is not attached to main.');
      if (!recordedRefsMatch()) return hold('the recorded main refs no longer match.');
      if (status()) return hold('the root checkout is dirty.');
      if (localOid === fetchedOid) return report(0, `Root already current at ${localOid}.`);
      if (running) return holdTerminal(running);
      if (projectRunning) return hold(`a live job of project ${projectRunning.name} is running in terminal ${projectRunning.address}.`);

      if (read('cat-file', '-t', fetchedOid) !== 'commit') throw new Error('fetched main does not name a commit');
      try {
        git(['merge-base', '--is-ancestor', localOid, fetchedOid]);
      } catch (error) {
        if (/** @type {{ status?: number }} */ (error).status !== 1) throw error;
        return hold('local main is not an ancestor of fetched main.');
      }
      const pinChanges = () => {
        const drift = workflowDrift({ cwd: root, commit: fetchedOid, root });
        // An optional contract absent at both refs is not an incoming change.
        return drift.length && git(['diff', '--name-only', '--no-renames', localOid, fetchedOid, '--', ...drift]);
      };
      const pinHold = (record) => hold(`retained job record ${record} must drain before the workflow pin contract changes.`);
      if (retained && pinChanges()) return pinHold(retained);

      try {
        stage = 'job inventory';
        const currentWorktrees = registeredWorktrees(root, git, platform);
        const current = await rootJobActivity({ hc, space: space.id, worktrees: currentWorktrees, platform, coordinator });
        if (current.running) return holdTerminal(current.running);
        if (!retained && current.retained && pinChanges()) return pinHold(current.retained);
        const folders = [...currentWorktrees.values()];
        if (platform === 'win32') {
          stage = 'native process observation';
          const holder = current.manual.length && windowsManualWorktreeHolder(manualProcessOps, current.manual, folders, (await terminalHolders(hc)).map(({ pid }) => pid));
          if (holder) return holdTerminal(holder);
        } else if (folders.length) {
          if ((platform !== 'linux' && platform !== 'darwin')
            || !current.local.some(({ address }) => address === coordinator.address)) throw new Error();
          stage = 'Herdr server list';
          const holders = await posixHolders(hc);
          const options = { ops: manualProcessOps, terminals: current.local, holders, coordinatorPid: coordinator.pid, platform };
          const currentScope = () => posixScope(options);
          stage = 'process table';
          const scope = currentScope();
          if (platform === 'darwin') {
            stage = 'job inventory';
            const confirmed = await rootJobActivity({ hc, space: space.id, worktrees: currentWorktrees, platform, coordinator });
            if (confirmed.running) return holdTerminal(confirmed.running);
            if (!retained && confirmed.retained && pinChanges()) return pinHold(confirmed.retained);
            if (!isDeepStrictEqual(current.local, confirmed.local)) throw new Error();
            stage = 'Herdr server list';
            if (!isDeepStrictEqual(holders, await posixHolders(hc))) throw new Error();
          }
          const holder = posixManualWorktreeHolder({ ...options, folders, scope, currentScope, enterStage: (next) => { stage = next; } });
          if (holder) return platform === 'darwin' ? hold('a live worktree holder is running.') : holdTerminal(holder);
        }
      } catch {
        return terminalUnavailable();
      }

      // Native observation can outlast the early Git checks. Verify the branch closest to the write.
      if (!recordedRefsMatch()) return hold('the recorded main refs no longer match.');
      if (status()) return hold('the root checkout is dirty.');
      if (!onMain()) return hold('the root is not attached to main.');
      git(['merge', '--ff-only', '--no-overwrite-ignore', fetchedOid]);
      if (!onMain() || read('rev-parse', '--verify', main) !== fetchedOid || status()) {
        throw new Error('the root tip or clean status could not be verified after the fast-forward');
      }
      return report(0, `Root advanced from ${localOid} to ${fetchedOid}.`);
    });
  } catch (error) {
    return report(1, `Root update unavailable: ${reasonOf(error)}`);
  }
}

// Tab `tabName` with id `tabId` as `herdr-app ls` shows it now, with every listed tab, or a throw unless it shows that tab
// once, in the project's space `space`.
/** @param {{ root: string, herdrApp: HerdrCommand, space: string, tabId: string, tabName: string, platform?: string }} options */
async function listOwnTab({ root, herdrApp, space, tabId, tabName, platform = process.platform }) {
  const spaces = await listSpaces(herdrApp);
  const [here] = localProjectSpaces(spaces, root, platform);
  const tabs = spaces.flatMap(({ tabs }) => tabs);
  const ownTab = here?.tabs.find(({ id, name }) => id === tabId && name === tabName);
  if (here?.id !== space || !ownTab || tabs.filter(({ id }) => id === tabId).length !== 1) {
    throw new Error(`herdr-app ls does not uniquely show ${tabName} as ${tabId} in space ${space}`);
  }
  return { ownTab, tabs };
}

// Tab `tabName` of space `space`, found among `tabs` or opened holding only a Help pane, which `helpPane` names when it was
// opened; a throw names why it could not be opened.
/** @param {{ root: string, herdrApp: HerdrCommand, space: string, tabs: { id: string, name: string }[], tabName: string, platform?: string }} options */
async function openHelpTab({ root, herdrApp, space, tabs, tabName, platform = process.platform }) {
  const tab = tabs.find(({ name: open }) => open === tabName);
  if (tab) return { tab, helpPane: undefined };
  // Herdr opens a shell by default. The bundled Help mod occupies a pane without starting a terminal.
  const opened = await herdrApp(['do', 'tab.new', '--space', space, '--name', tabName, '--folder', root, '--focus', 'false', '--mod', 'help']);
  if (opened.code !== 0) throw new Error(opened.stderr.trim() || `exit ${opened.code}`);
  const created = JSON.parse(opened.stdout);
  if (created?.space !== space || typeof created.tab !== 'string' || !created.tab
    || tabs.some(({ id }) => id === created.tab) || typeof created.pane !== 'string' || !created.pane) {
    throw new Error('herdr-app tab.new returned no distinct job tab and Help pane in the project space');
  }
  return { tab: (await listOwnTab({ root, herdrApp, space, tabId: created.tab, tabName, platform })).ownTab, helpPane: /** @type {string} */ (created.pane) };
}

// The local terminal address `hc run --json` reply `launched` names, distinct from `parent`, or throws `refusal`.
/** @param {{ stdout: string }} launched @param {string | undefined} parent @param {string} refusal @returns {string} */
function launchedAddress(launched, parent, refusal) {
  const address = JSON.parse(launched.stdout)?.address;
  if (typeof address !== 'string' || !LOCAL_HERDR_TERMINAL.test(address) || address === parent) throw new Error(refusal);
  return address;
}

// Closes Help pane `helpPane` once the app shows terminal `address`, which `hc run` started in tab `tab`; a throw names why
// the pane was kept.
/** @param {{ root: string, herdrApp: HerdrCommand, space: string, tab: string, tabName: string, helpPane: string, address: string, platform?: string }} options */
async function closeAdoptedHelpPane({ root, herdrApp, space, tab, tabName, helpPane, address, platform = process.platform }) {
  // Close the Help pane only after the app has adopted the terminal in this tab.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (attempt > 0) await delay(100);
    const { ownTab, tabs } = await listOwnTab({ root, herdrApp, space, tabId: tab, tabName, platform });
    if (!Array.isArray(ownTab.terminals)) throw new Error(`herdr-app ls returned no terminal list for ${tabName}`);
    if (tabs.some(({ terminals }) => Array.isArray(terminals) && terminals.some((entry) => entry?.pane === helpPane))) {
      throw new Error(`herdr-app ls shows Help pane ${helpPane} as a terminal`);
    }
    if (ownTab.terminals.some((entry) => entry?.terminal === address && typeof entry.pane === 'string' && entry.pane)) {
      const closed = await herdrApp(['do', 'pane.close', JSON.stringify({ pane: helpPane })]);
      if (closed.code !== 0) throw new Error(`herdr-app pane.close failed: ${closed.stderr.trim() || `exit ${closed.code}`}`);
      return;
    }
  }
  throw new Error(`herdr-app ls did not show ${address} in ${tabName}`);
}

// Starts card `card`'s job as a kept session running the resume skill, an hc child of terminal `parent`, the coordinator's,
// in tab `job <card>` of the project's space, opened when it is not. The session starts under the run mark `now()`, the
// binding to this one card and the coordinated-job mark FABRAIK_COORDINATED_JOB=1; its model and effort are `jobChoice` when the owner names one for a fresh job of either runtime, else fetched main's `coordinator` setting for Claude and Codex's own settings for Codex; a Claude job's `fabraik.model` and `fabraik.effort` labels always record them, a Codex job's only when a choice was named. A `jobChoice` whose model runs on the other runtime is refused (exit 1) before anything starts, and a continued job ignores it. It is not observed: it is reported as starting.
// Refused, exit 1, before any GitHub read where `parent` is missing, that setting cannot be read (the cause is printed) or a live terminal of the card is
// running a program for it. Before any tab, a card with a job branch, worktree or draft pull request (see listUnfinished) starts
// only on the verdict `continue` or `stopped`, `hostname` naming this machine, and is refused, naming its verdict, on any other or where a
// read fails; a card with none needs a startable Ready card or a verified same-parent Codex stale claim. Under `capLock` it
// counts running places, the live job terminals running that are not blocked on the owner, and refuses at `cap()` of them. It verifies the parent is the project's sole running Coordinator on an installed
// runtime and rereads recorded jobs and registered worktree holders before choosing the runtime. A new job uses the
// requested runtime, else its named model's runtime, else the live Coordinator's runtime, except that under an Antigravity Coordinator a fresh job runs Claude Code (Codex where Claude Code is not installed) and a Claude job there uses Opus at medium (`jobRuntimeUnder`, `claudeSessionOf`). Existing jobs keep their runtime. A conflicting request refuses
// before any mutation. Launching Codex requires a preflight and binding reader. An unreadable reply, record, cap or
// lock refuses, naming its cause. Exit 0 started the session.
// On `stopped` it continues that live terminal under the same cap check: it removes the `fabraik.stopped` label, then sends
// `Carry on with card #N.` with no force; a failed label or send prints its cause and exits 1, the label not put back.
// After a restart, Claude resumes the recorded session and removes the old records after the replacement's labels match.
// Codex resumes the bound native thread, observes its replacement's own binding outside the cap lock, and reacquires it to
// recheck eligibility and both records before removing the predecessor. Failed Codex proof leaves both records available.
// A home coordinating the project at `root` from `coordinatorRoot` reads and moves the board `readBoard` names, verifies `parent`
// in its own space and opens tabs in the project's. Its Coordinator runs under the home's own settings, so only the job's
// runtime is checked against the project's installed runtimes. Before any label, send or run it refuses, exit 1, while the
// project's own space runs a Coordinator, and refuses any Codex job, fresh, recorded or stopped, whose binding needs a
// Coordinator in the project's space.
/** @param {TrackerTools & { root: string, coordinatorRoot?: string, card: number, login?: string, runtimeOverride?: 'claude' | 'codex', jobChoice?: { model: string, effort: string, runtime: 'claude' | 'codex' }, herdrApp: HerdrCommand, hc: HerdrCommand, parent: string | undefined, hostname: string, transcript: (session: string) => 'file' | 'link' | undefined, newSessionId: () => string, now: () => number, cap: () => number, capLock: <T>(work: () => Promise<T>) => Promise<T>, git: (args: string[]) => string, platform?: NodeJS.Platform, node?: string, checkCodexHooks?: (options: { root: string }) => CodexHookPreflight | Promise<CodexHookPreflight>, readCodexBinding?: (options: { root: string, address: string, wait: boolean }) => CodexBinding | null | Promise<CodexBinding | null>, readCodexClaimHistory?: (options: { root: string, threadId: string }, preflight: CodexHookPreflight) => unknown | Promise<unknown> }} options */
export async function startJob({ root, coordinatorRoot = root, card, login, runtimeOverride, jobChoice, herdrApp, hc, parent, hostname, transcript, newSessionId, now, cap, capLock, git, print,
  platform = process.platform, node = process.execPath, checkCodexHooks, readCodexBinding: observeCodexBinding, readCodexClaimHistory, readBoard, ...tracker }) {
  if (!parent) {
    print(`Card ${card} not started: HC_TERMINAL_ID names no coordinator terminal.`);
    return 1;
  }
  let settings;
  try {
    settings = coordinatorSetting(git);
  } catch (error) {
    print(`Card ${card} not started: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
  const { space, code } = await projectSpace({ root, herdrApp, print, platform });
  if (code !== undefined) return code;
  if (!space) {
    print(`No Herdr space has folder ${root}; open the coordinator first.`);
    return 1;
  }
  if (coordinatorRoot !== root) {
    let own;
    try {
      own = await coordinatorTerminals({ root, herdrApp, hc, platform });
    } catch (error) {
      print(`Card ${card} not started: ${/** @type {Error} */ (error).message}`);
      return 1;
    }
    if (own.terminals.some(({ running }) => running)) {
      print(`Card ${card} not started: ${root} is coordinated from the home, but its own space ${space.id} still runs a Coordinator; close it first.`);
      return 1;
    }
  }
  // hc names are unique among live terminals and 1-32 of a-z 0-9 - _; the folder is cut to leave room for the card.
  const suffix = `-job-${card}`;
  const name = basename(root).toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32 - suffix.length) + suffix;
  let earlierRecords;
  try {
    earlierRecords = await jobRecords({ hc, space: space.id, card });
  } catch (error) {
    print(`Card ${card} not started: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
  const running = earlierRecords.find((record) => record.running && !stoppedKind(record));
  if (running) {
    print(`Card ${card} not started: terminal ${running.address} is still running a program for it; hc read ${running.address} shows it.`);
    return 1;
  }
  const gate = trackerGate(tracker.rawGh);
  /** @type {import('./board.mjs').BoardIdentity | undefined} */
  let board;
  let unfinished;
  let earlierWorktree;
  const stoppedWindowsLaunchers = runtimeOverride !== undefined && platform === 'win32';
  try {
    board = readBoard?.(gate.gh);
    const worktrees = registeredWorktrees(root, git);
    earlierWorktree = worktrees.get(card);
    [unfinished] = await unfinishedJobs({ root, git, gate, board, hc, space: space.id, hostname, only: card, worktrees, stoppedWindowsLaunchers });
  } catch (error) {
    const ended = gate.ended(print);
    if (ended !== undefined) return ended;
    print(`Card ${card} not started: ${oneLine(/** @type {Error} */ (error).message)}`);
    return 1;
  }
  const prebranchCodex = !unfinished && earlierRecords.some(isCodexJobRecord);
  if (!unfinished && !prebranchCodex) {
    let cards;
    try {
      cards = startableCards(gate.gh, print, board);
    } catch (error) {
      const ended = gate.ended(print);
      if (ended === undefined) throw error;
      return ended;
    }
    const ended = gate.ended(print);
    if (ended !== undefined) return ended;
    if (!cards) return 1;
    if (!cards.some(({ number }) => number === card)) {
      print(`Card ${card} is not a startable Ready card.`);
      return 1;
    }
  } else if (unfinished && unfinished.verdict !== 'continue' && unfinished.verdict !== 'stopped') {
    print(`Card ${card} is not started: ${unfinished.verdict}: ${unfinished.detail}.`);
    return 1;
  }
  const stopped = unfinished?.verdict === 'stopped' ? unfinished : undefined;
  // The count and the launch share the cap lock, so two starts cannot both take the last place.
  try {
    const result = await capLock(async () => {
      const limit = cap();
      if (!Number.isInteger(limit) || limit < 1) throw new Error(`the cap must be a whole number of at least 1, not ${JSON.stringify(limit)}`);
      const taken = await placesTaken(hc, now);
      if (taken.length >= limit) {
        print(`Card ${card} not started: ${taken.length} of ${limit} running places are taken (cards ${taken.join(', ')}); a job waiting on the owner takes none.`);
        return 1;
      }
      const { currentSpace, coordinator, runtime } = await soleCoordinator({ root, coordinatorRoot, herdrApp, hc, space: space.id, parent, platform });
      if (coordinatorRoot === root && !coordinatorRuntimesOf(settings, settings.installed).includes(runtime)) {
        throw new Error(`the Coordinator runtime ${runtime} is not installed on fetched main`);
      }

      const worktree = registeredWorktrees(root, git).get(card);
      const holders = await runningTerminals({ hc, space: space.id, worktrees: new Map([[card, worktree]]), stoppedWindowsLaunchers });
      const holder = holders.get(card);
      const records = await jobRecords({ hc, space: space.id, card });
      const runningJob = records.find((record) => record.running && !stoppedKind(record));
      const activeAddress = holder && !holder.stopped ? holder.address : runningJob?.address;
      if (activeAddress) {
        print(`Card ${card} not started: terminal ${activeAddress} is still running a program for it.`);
        return 1;
      }
      if (worktree !== earlierWorktree) throw new Error('the registered worktree changed since the card was read');
      const old = records.map(({ address }) => address);
      if (earlierRecords.length !== old.length || earlierRecords.some(({ address }) => !old.includes(address))
        || holder?.address !== stopped?.address
        || (holder && stopped?.detail !== `${holder.stopped}, terminal ${holder.address}`)) {
        throw new Error('the job terminal records changed since the card was read');
      }
      const requireJobRuntime = (jobRuntime) => {
        if (runtimeOverride !== undefined && runtimeOverride !== jobRuntime) {
          throw new Error(`the recorded job runtime is ${jobRuntime}; using ${runtimeOverride} would switch an existing job's runtime`);
        }
        if (!settings.installed.includes(jobRuntime)) throw new Error(`the job runtime ${jobRuntime} is not installed on fetched main`);
      };
      const recordedRuntime = prebranchCodex || records.some(isCodexJobRecord)
        ? 'codex' : records.length > 0 ? 'claude' : undefined;
      if (coordinatorRoot !== root && (runtimeOverride === 'codex' || jobChoice?.runtime === 'codex'
        || (recordedRuntime ?? runtimeOverride ?? jobChoice?.runtime ?? jobRuntimeUnder(runtime, settings.installed)) === 'codex')) {
        print(`Card ${card} not started: a Codex job in a project the home coordinates cannot bind to its coordinator; start it as a Claude Code job.`);
        return 1;
      }
      if (stopped) {
        if (runtimeOverride !== undefined) {
          const address = stopped.address;
          const native = await readRecord(hc, address, 'verify the stopped job runtime', (record) => record);
          const jobRuntime = native?.address === address && native.state === 'live' && holder
            && stoppedKind(interpretTerminal(native, true)) === holder.stopped && stoppedJobRuntime(native, root, platform, node);
          if (!jobRuntime) throw new Error(`the recorded job runtime at ${address} could not be verified`);
          requireJobRuntime(jobRuntime);
        }
        // The label goes first and is not put back: a failed send leaves the job counted again, the safe side.
        const cleared = await hc(['label', stopped.address, 'fabraik.stopped=']);
        const sent = cleared.code === 0 ? await hc(['send', stopped.address, `Carry on with card #${card}.`]) : cleared;
        if (sent.code !== 0) {
          print(`Card ${card} not continued: hc ${cleared.code === 0 ? 'send' : 'label'} ${stopped.address} failed: ${sent.stderr.trim() || `exit ${sent.code}`}${sent.code === 9 ? ' (blocked)' : ''}.`);
          return 1;
        }
        print(`Card ${card}'s stopped job ${stopped.address} was told to carry on.`);
        if (jobChoice) print(KEPT_CHOICE_LINE(card));
        return 0;
      }
      const recorded = recordedRuntime === 'claude' ? recordedSession(records, transcript) : undefined;
      if (recorded?.cause) {
        print(`Card ${card}'s session ${recorded.session} could not be resumed: ${recorded.cause}; nothing was started. hc rm ${old.join(' and hc rm ')} lets start begin card ${card} as a new session.`);
        return 1;
      }
      const jobRuntime = recordedRuntime ?? runtimeOverride ?? jobChoice?.runtime ?? jobRuntimeUnder(runtime, settings.installed);
      requireJobRuntime(jobRuntime);
      if (jobChoice && recordedRuntime === undefined && jobChoice.runtime !== jobRuntime) {
        throw new Error(`the model ${jobChoice.model} runs only a ${RUNTIME_NAMES[jobChoice.runtime]} job, not this ${RUNTIME_NAMES[jobRuntime]} job`);
      }
      const verifyPrebranchStart = async (step) => {
        const liveParent = await coordinatorTerminals({ root, coordinatorRoot, herdrApp, hc, platform });
        const live = liveParent.terminals.filter(({ running }) => running);
        if (liveParent.space?.id !== space.id || live.length !== 1 || !isDeepStrictEqual(live[0], coordinator)) {
          throw new Error(`the sole native Coordinator changed before ${step}`);
        }
        const other = await runningTerminals({ hc, space: space.id, worktrees: new Map([[card, undefined]]) });
        if (other.has(card)) throw new Error(`a competing job holder appeared before ${step}`);
        const worktrees = registeredWorktrees(root, git);
        if (jobSources({ worktrees, git, gh: gate.gh }).has(card)) throw new Error(`a job source appeared before ${step}`);
      };
      let codexPreflight;
      let predecessor;
      let prebranchReady;
      if (jobRuntime === 'codex') {
        if (!checkCodexHooks || !observeCodexBinding) throw new Error(CODEX_LAUNCH_HELD);
        const hooks = await checkCodexHooks({ root });
        if (hooks?.status !== 'ready' || !isCodexExecutablePath(hooks.executable) || typeof hooks.verifyExecutable !== 'function') throw new Error(CODEX_LAUNCH_HELD);
        codexPreflight = hooks;
        if (records.length > 0) {
          if (records.length !== 1 || (!prebranchCodex && unfinished?.verdict !== 'continue')) {
            throw new Error('Codex recovery requires an eligible job and one stopped predecessor');
          }
          const [{ address, native, live }] = records;
          if (prebranchCodex && live !== (native.state === 'live')) throw new Error('the stopped Codex job record has conflicting native states');
          const receipt = await observeCodexBinding({ root, address, wait: false });
          const proof = { root, card, space: space.id, address };
          const binding = boundCodexJob(native, receipt, proof);
          predecessor = { binding, argv: native.argv, live: native.state === 'live', choice: recordedCodexChoice(native.labels, native.argv, binding.threadId) };
          if (prebranchCodex) {
            const { gh } = gate;
            const before = readClaimState(gh, card, board);
            if (claimStateEligible(before, 'Ready', undefined)) {
              prebranchReady = before;
            } else {
              if (binding.parentAddress !== parent) throw new Error('the stopped Codex job belongs to a different Coordinator; the stale claim was kept');
              if (!readCodexClaimHistory) throw new Error('native Codex claim history is unavailable');
              verifiedClaim(before, binding, login, board);
              const items = await readCodexClaimHistory({ root, threadId: binding.threadId }, codexPreflight);
              verifyClaimHistory(items, binding, before, login);
              await verifyPrebranchStart('stale claim repair');
              const latest = await jobRecords({ hc, space: space.id, card });
              if (!isDeepStrictEqual(latest, records)) throw new Error('the job records changed before stale claim repair');
              const confirmed = await observeCodexBinding({ root, address, wait: false });
              if (!isDeepStrictEqual(confirmed, binding)) throw new Error('the Codex binding changed before stale claim repair');
              const current = readClaimState(gh, card, board);
              if (!isDeepStrictEqual(current, before)) throw new Error('the tracker card or claim changed before stale claim repair');
              prebranchReady = repairClaim(gh, card, login, before, print, board);
            }
          }
        }
      }
      // A Claude job runs its workflow from the store's verified copy of one commit: a fresh start's local main, a resume's
      // recorded commit, or local main for a pre-pin job's resume.
      let pin;
      let driftNotice;
      if (jobRuntime === 'claude') {
        const store = workflowStore(root);
        if (recorded?.workflow) {
          const { commit, mark } = recorded.workflow;
          const dir = join(store, commit);
          if (mark !== undefined && mark !== dir) {
            print(`Card ${card}'s session ${recorded.session} could not be resumed: its workflow root mark ${mark} is not ${dir}; nothing was started. hc rm ${old.join(' and hc rm ')} lets start begin card ${card} as a new session.`);
            return 1;
          }
          // Like a fresh start's, the recorded version must be on the reviewed main before any of it is written or run.
          let reviewed;
          try {
            reviewed = onReviewedMain({ cwd: root, commit });
            if (reviewed) ensureWorkflowSnapshot(root, commit, dir);
          } catch (error) {
            print(`Card ${card}'s session ${recorded.session} could not be resumed: its workflow version ${commit} cannot be read (${/** @type {Error} */ (error).message}); nothing was started. `
              + 'Owner route: confirm this repository and the job\'s original watch-state directory; on GitHub convert its pull request to draft, turn off auto-merge '
              + 'and remove its forwarding hook; wait for the old watch to end; from the root checkout, with XDG_STATE_HOME set so that directory is the state directory, '
              + `run node scripts/merge-watch.mjs <n>; confirm the original record file is absent before hc rm ${old.join(' and hc rm ')}.`);
            return 1;
          }
          if (!reviewed) {
            print(`Card ${card}'s session ${recorded.session} could not be resumed: its workflow version ${commit} is not on the reviewed origin/main; nothing was started. hc rm ${old.join(' and hc rm ')} lets start begin card ${card} as a new session.`);
            return 1;
          }
          pin = { commit, dir };
        } else {
          const commit = selectWorkflowVersion({ cwd: root });
          pin = { commit, dir: join(store, commit) };
          ensureWorkflowSnapshot(root, commit, pin.dir);
        }
        if (recorded) {
          let drifted;
          try {
            drifted = workflowDrift({ cwd: root, commit: pin.commit, root }).join(', ');
          } catch (error) {
            drifted = `shared contracts (they could not be compared: ${/** @type {Error} */ (error).message})`;
          }
          if (drifted) {
            driftNotice = `Workflow drift: the integration checkout's ${drifted} differ from this job's workflow version ${pin.commit}, which it keeps, so its delivery stays stopped. `
              + 'Recover by withdrawing with gh pr ready <n> --undo while the pull request is still open, then running node "$FABRAIK_WORKFLOW_ROOT/scripts/merge-watch.mjs" <n> until no record is retained; '
              + 'only then are its records removed and a new job started.';
            print(`Card ${card}'s job is told: ${driftNotice}`);
          }
        }
      }
      const tabName = `job ${card}`;
      const failed = (reply) => reply.stderr.trim() || `exit ${reply.code}`;
      let tab;
      let helpPane;
      try {
        ({ tab, helpPane } = await openHelpTab({ root, herdrApp, space: space.id, tabs: currentSpace.tabs, tabName, platform }));
      } catch (error) {
        print(`Card ${card} not started: tab ${tabName} could not be opened: ${/** @type {Error} */ (error).message}`);
        return 1;
      }
      const runStart = predecessor?.binding.runStart ?? recorded?.runStart ?? new Date(now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
      const launch = async (runtimeLabels, argv) => {
        const launched = await hc(['run', '--bg', '--keep', '--parent', coordinator.address, '--outlive-parent', '--name', name, '--cwd', root,
          '--label', `herdr.space=${space.id}`, '--label', `herdr.tab=${tab.id}`, '--label', 'fabraik.role=job', '--label', `fabraik.space=${space.id}`,
          '--label', `fabraik.card=${card}`, ...runtimeLabels.flatMap((label) => ['--label', label]), '--label', `fabraik.runstart=${runStart}`, '--json', '--', ...argv]);
        if (launched.code !== 0 || !helpPane) return launched;
        try {
          await closeAdoptedHelpPane({ root, herdrApp, space: space.id, tab: tab.id, tabName, helpPane,
            address: launchedAddress(launched, parent, 'hc run returned no distinct local job terminal'), platform });
        } catch (error) {
          print(`Card ${card}'s Help pane ${helpPane} was kept: ${/** @type {Error} */ (error).message}.`);
        }
        return launched;
      };
      const marks = jobLaunchMarks(card, runStart, pin?.dir);
      if (codexPreflight) {
        const { executable, verifyExecutable } = codexPreflight;
        const thread = predecessor?.binding.threadId;
        const prompt = thread ? `Your session was resumed after a restart. Carry on with card #${card}.` : jobPrompt(card);
        const deliveryGuidance = 'For delivery follow the Codex Herdr job route in .agents/skills/resume/references/herdr-job.md. Merge only with the pinned merge once the required checks pass; only the show-me-first label waits for the owner.';
        const choice = predecessor ? predecessor.choice : jobChoice;
        const argv = [...marks, executable, ...CODEX_JOB_FLAGS, ...(thread ? ['resume', thread] : []),
          ...(choice ? ['-m', choice.model, '-c', `model_reasoning_effort=${choice.effort}`] : []),
          '--', `${bindFirst}${prompt} ${deliveryGuidance}`];
        if (predecessor?.live) {
          const address = predecessor.binding.terminalAddress;
          const native = await readRecord(hc, address, 'recheck the idle Codex predecessor', (record) => record);
          boundCodexJob(native, predecessor.binding, { root, card, space: space.id, address, argv: predecessor.argv });
          if (native.state === 'live') {
            const killed = await hc(['kill', address]);
            if (killed.code !== 0) throw new Error(`hc kill ${address} failed: ${failed(killed)}`);
          }
        }
        if (prebranchReady) {
          await verifyPrebranchStart('Codex recovery launch');
          if (!isDeepStrictEqual(readClaimState(gate.gh, card, board), prebranchReady)) {
            throw new Error('the Ready tracker card or claim changed before Codex recovery launch');
          }
        }
        verifyExecutable();
        const launched = await launch(['fabraik.runtime=codex', ...(choice ? [`fabraik.model=${choice.model}`, `fabraik.effort=${choice.effort}`] : [])], argv);
        if (launched.code !== 0) throw new Error(`hc run failed: ${failed(launched)}`);
        if (predecessor) {
          let address;
          try {
            address = JSON.parse(launched.stdout)?.address;
          } catch {
            // Keep the predecessor when the exact replacement is unknown.
          }
          if (typeof address !== 'string' || !LOCAL_HERDR_TERMINAL.test(address) || address === predecessor.binding.terminalAddress || address === parent) {
            throw new Error('hc run did not return a distinct local replacement address; the previous Codex record was kept');
          }
          return { predecessor, address, argv, prebranchReady, codexPreflight };
        }
        print(`Card ${card}'s Codex job session ${name} is starting in tab ${tabName}${choice ? `, requesting model ${choice.model} at effort ${choice.effort}` : ''}: hc get ${name} --json shows it.`);
        return 0;
      }
      const session = recorded ? recorded.session : newSessionId();
      const workflow = /** @type {{ commit: string }} */ (pin).commit;
      const fallback = claudeSessionOf(settings);
      const { model, effort } = recorded ? { model: recorded.model ?? fallback.model, effort: recorded.effort ?? fallback.effort } : jobChoice ?? fallback;
      const labels = { 'fabraik.card': String(card), 'fabraik.session': session, 'fabraik.runstart': runStart, 'fabraik.workflow': workflow, 'fabraik.model': model, 'fabraik.effort': effort };
      // Windows has no /usr/bin/env: its tab runs this repository's launch-job command, which sets the same marks.
      const launcher = platform === 'win32' ? [node, win32.join(root, 'scripts', 'coordinator.mjs'), 'launch-job'] : marks.slice(0, 1);
      const run = (claude) => launch([`fabraik.session=${session}`, `fabraik.workflow=${workflow}`, `fabraik.model=${model}`, `fabraik.effort=${effort}`], [...launcher, ...marks.slice(1), `ANTHROPIC_MODEL=${model}`,
        `CLAUDE_CODE_EFFORT_LEVEL=${effort}`, 'claude', '--permission-mode', 'auto', ...claude]);
      if (!recorded) {
        const launched = await run(['--session-id', session, '--', jobPrompt(card)]);
        if (launched.code !== 0) {
          print(`Card ${card} not started: hc run failed: ${failed(launched)}`);
          return 1;
        }
        print(`Card ${card}'s job session ${name} is starting in tab ${tabName} with session ${session}, requesting model ${model} at effort ${effort}, not yet confirmed: hc get ${name} --json shows it.`);
        return 0;
      }

      const unresumed = `Card ${card}'s session ${session} could not be resumed: `;
      const kept = `the old record ${old.join(', ')} is kept, so start ${card} tries again`;
      // hc kill is final for a kept terminal and keeps its record and labels, so the old record stays until the replacement is confirmed.
      for (const { address } of records.filter(({ live }) => live)) {
        const killed = await hc(['kill', address]);
        if (killed.code !== 0) {
          print(`${unresumed}hc kill ${address} failed: ${failed(killed)}; nothing was started, and ${kept}.`);
          return 1;
        }
      }
      const launched = await run(['--resume', session, '--', driftNotice ? `${resumePrompt(card)} ${driftNotice}` : resumePrompt(card)]);
      if (launched.code !== 0) {
        print(`${unresumed}hc run failed: ${failed(launched)}; ${kept}.`);
        return 1;
      }
      let replacement;
      try {
        replacement = JSON.parse(launched.stdout).address;
      } catch {
        // An unreadable reply leaves the replacement unknown, refused below.
      }
      if (typeof replacement !== 'string') {
        print(`${unresumed}hc run printed no address to confirm its replacement ${name} by; ${kept}, and hc ls --label fabraik.card=${card} --all --json shows what runs.`);
        return 1;
      }
      let mismatch;
      try {
        const carried = await readRecord(hc, replacement, 'show its labels', (record) => record.labels);
        mismatch = RESUMED_LABELS.filter((label) => carried?.[label] !== labels[label]).map((label) => `${label} ${carried?.[label]}, not ${labels[label]}`).join('; ');
      } catch (error) {
        mismatch = /** @type {Error} */ (error).message;
      }
      if (mismatch) {
        const removal = await removeReplacement(hc, replacement);
        print(`${unresumed}its replacement ${replacement} carries ${mismatch}; ${removal ? `the replacement was not removed (${removal})` : 'the replacement was removed'}, and ${kept}.`);
        return 1;
      }
      if (recorded.model) {
        if (jobChoice) print(KEPT_CHOICE_LINE(card));
      } else {
        print(`Card ${card} started before its model and effort were recorded, so it resumes on ${model} at effort ${effort}${jobChoice ? '; a named choice applies only to a job that starts fresh.' : '.'}`);
      }
      // The replacement carries the label, so a pre-pin job now records local main.
      if (!recorded.workflow) print(`Card ${card}'s job had no recorded workflow version; its replacement records local main ${workflow} as its workflow version.`);
      const unremoved = [];
      for (const address of old) {
        const removed = await hc(['rm', address]);
        if (removed.code !== 0) unremoved.push(`hc rm ${address} failed: ${failed(removed)}`);
      }
      print(`Card ${card}'s job session ${name} is resuming session ${session} in tab ${tabName}, not yet confirmed: hc get ${replacement} --json shows it.`);
      if (unremoved.length === 0) return 0;
      print(`Its old record is not all removed: ${unremoved.join('; ')}.`);
      return 1;
    });
    if (typeof result === 'number') return result;

    const { predecessor, address, argv, prebranchReady, codexPreflight } = result;
    const prior = predecessor.binding;
    const original = prior.terminalAddress;
    try {
      const observation = { root, address };
      const receipt = await observeCodexBinding?.({ ...observation, wait: true })
        ?? await observeCodexBinding?.({ ...observation, wait: false });
      const proof = { root, card, space: space.id, address, parent, prior, argv, replacement: true, choice: predecessor.choice };
      const replacement = await readRecord(hc, address, 'read the Codex replacement', (record) => record);
      const binding = boundCodexJob(replacement, receipt, proof);
      await capLock(async () => {
        const worktrees = registeredWorktrees(root, git);
        if (!prebranchReady && worktrees.get(card) !== earlierWorktree) throw new Error('the registered worktree changed during Codex recovery');
        const [current] = await unfinishedJobs({ root, git, gate, hc, space: space.id, hostname, only: card, worktrees, except: address });
        if ((current && current.verdict !== 'continue') || (!prebranchReady && (!current || current.detail !== unfinished?.detail))) {
          throw new Error(`the eligible job sources or holders changed during Codex recovery${current ? ` (${current.detail})` : ''}`);
        }
        const verifyCleanupRecords = async () => {
          if (prebranchReady) {
            const holders = await runningTerminals({ hc, space: space.id, except: address, worktrees: new Map([[card, worktrees.get(card)]]) });
            if (holders.has(card)) throw new Error('a competing job holder appeared during Codex recovery');
          }
          const records = await jobRecords({ hc, space: space.id, card });
          const old = records.find((record) => record.address === original);
          const next = records.find((record) => record.address === address);
          if (records.length !== 2 || old?.native.state !== 'finished' || old.live || !next?.live || stoppedKind(next)) {
            throw new Error('the Codex predecessor and replacement are no longer the only stopped and running records');
          }
          boundCodexJob(old.native, prior, { root, card, space: space.id, address: original, argv: predecessor.argv });
          boundCodexJob(next.native, binding, proof);
        };
        // The replacement can finish claiming while Herdr reads are in flight.
        await verifyCleanupRecords();
        if (prebranchReady) {
          const claimState = readClaimState(gate.gh, card, board);
          if (isDeepStrictEqual(claimState, prebranchReady)) {
            if (current) throw new Error('a job source appeared without a verified replacement claim');
          } else {
            if (claimState.board.id !== prebranchReady.board.id || claimState.position <= prebranchReady.position || claimState.logins.length !== 1) {
              throw new Error('the Ready card changed without a new claim on the same board item');
            }
            verifiedClaim(claimState, binding, login, board);
            const { id, url } = claimState.claim;
            if (prebranchReady.comments.some((comment) => comment.id === id || comment.url === url)) {
              throw new Error('the replacement claim was already present before launch');
            }
            if (!readCodexClaimHistory) throw new Error('native Codex claim history is unavailable');
            const items = await readCodexClaimHistory({ root, threadId: binding.threadId }, codexPreflight);
            verifyClaimHistory(items, binding, claimState, login);
            await verifyCleanupRecords();
            if (!isDeepStrictEqual(readClaimState(gate.gh, card, board), claimState)) {
              throw new Error('the tracker card or claim changed before Codex predecessor cleanup');
            }
          }
        }
        const removed = await hc(['rm', original]);
        if (removed.code !== 0) throw new Error(`hc rm ${original} failed: ${removed.stderr.trim() || `exit ${removed.code}`}`);
      });
      if (jobChoice) {
        print(predecessor.choice
          ? KEPT_CHOICE_LINE(card)
          : `Card ${card}'s Codex job has no recorded model and effort, so Codex chooses them as it resumes; a named choice applies only to a job that starts fresh.`);
      }
      print(`Card ${card}'s Codex job resumed its bound thread ${prior.threadId} at ${address}.`);
      return 0;
    } catch (error) {
      const ended = gate.ended(print);
      if (ended !== undefined) return ended;
      print(`Card ${card}'s Codex replacement ${address} could not be confirmed: ${/** @type {Error} */ (error).message}; the previous record ${original} was kept.`);
      return 1;
    }
  } catch (error) {
    print(`Card ${card} not started: ${/** @type {Error} */ (error).message}`);
    return gate.ended(print) ?? 1;
  }
}

const DELIVERY_PR_FIELDS = 'number,url,state,isDraft,isCrossRepository,headRefName,headRefOid,baseRefName,autoMergeRequest,mergedAt,mergeCommit';
const DELIVERY_PROBE_MS = 5_000;
const DELIVERY_CLEANUP_MS = 50_000;
const DELIVERY_CONTENTION = 'Waiting for another delivery in this repository';
const DELIVERY_PENDING = 'Waiting for delivery readiness.';
const DELIVERY_CLEANUP = 'Waiting for the previous merge watch to finish cleaning up.';
const DELIVERY_LABEL = 'fabraik.delivery';
const DELIVERY_PROCESS_EXITED = 'FABRAIK_DELIVERY_PROCESS_EXITED';
const DELIVERY_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const DELIVERY_HEAD = /^[a-f0-9]{40}$/;
const DELIVERY_DIGEST = /^[a-f0-9]{64}$/;
const positiveNumber = (value) => Number.isSafeInteger(value) && value > 0;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const entryAt = (path) => lstatSync(path, { throwIfNoEntry: false });
const beneath = (path, parent) => path === parent || path.startsWith(parent + sep);
const hasKeys = (value, keys) => isRecord(value) && Object.keys(value).sort().join(',') === keys;
const deliveryUid = () => /** @type {() => number} */ (process.getuid)();
const deliveryError = (reason) => new Error(reason.startsWith('Delivery stopped:') ? reason : `Delivery stopped: ${reason}`);
const reasonOf = (error) => error instanceof Error ? error.message : String(error);

// The start time distinguishes a reused PID: Linux reads /proc, where a zombie cannot own a delivery, and Windows reads
// Get-Process, whose empty answer means the process has gone.
export function deliveryProcessStart(pid, platform = process.platform, exec = execFileSync) {
  if (platform === 'win32') {
    const start = String(exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id $env:FABRAIK_DELIVERY_PID).StartTime.ToUniversalTime().Ticks'], {
      encoding: 'utf8', windowsHide: true, env: { ...process.env, FABRAIK_DELIVERY_PID: String(pid) },
    })).trim();
    if (!/^\d+$/.test(start)) throw deliveryError('the delivery process is no longer live.');
    return start;
  }
  const line = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = line.slice(line.lastIndexOf(')') + 2).split(' ');
  const start = fields[19];
  if (!/^\d+$/.test(start)) throw deliveryError('the delivery process is no longer live.');
  if (fields[0] === 'Z' || fields[0] === 'X') {
    throw Object.assign(deliveryError('the delivery process is no longer live.'), { code: DELIVERY_PROCESS_EXITED });
  }
  return start;
}

// On Windows the delivery's nearest claude.exe ancestor is the job's Claude Code only when the job terminal's
// foreground started it.
function windowsJobClaude(table, pid, foregroundPid) {
  const seen = new Set();
  let current = pid;
  while (!seen.has(current)) {
    seen.add(current);
    const row = table.find((entry) => entry.pid === current);
    if (!row) return false;
    if (row.name?.toLowerCase() === 'claude.exe') return row.ppid === foregroundPid;
    current = row.ppid;
  }
  return false;
}

function sameDeliveryProcess({ pid, start }, readProcessStart) {
  try {
    return readProcessStart(pid) === start;
  } catch {
    return false;
  }
}

function verifyDeliveryOrigin({ git, gh, origin, slug, binding }) {
  const verified = originRepository({ git, exec: gh, origin });
  const { id, nameWithOwner: repo } = verified;
  if (!DELIVERY_REPO.test(repo) || repo.toLowerCase() !== slug.toLowerCase() || id.length > 256
    || (binding && binding.repositoryId !== id)) {
    throw deliveryError('GitHub could not verify the explicit origin repository.');
  }
  return verified;
}

// Capture the Herdr generation independently of whichever program currently has foreground focus.
// Herdr's seen and pinned labels are mutable display metadata.
function deliveryGeneration(terminal) {
  const { address, cwd, created_ms, parent, pid, labels } = terminal ?? {};
  const {
    [DELIVERY_LABEL]: delivery, 'herdr.seen': ignoredSeen, 'herdr.pinned': ignoredPinned, ...generationLabels
  } = labels ?? {};
  return { address, cwd, created_ms, parent, pid, labels: generationLabels, delivery };
}

function sameDeliveryRow(original, current) {
  return original.address === current.address && original.cwd === current.cwd && original.created_ms === current.created_ms
    && original.parent === current.parent && isDeepStrictEqual(original.labels, current.labels);
}

function labelState(value) {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

// On Windows, which has no owner ids or folder modes, the lane must lie inside the user profile, as the cap lock's folder must.
function checkedLaneDirectory(path, create, { accountHome, platform }) {
  if (!managedPath(path)) throw deliveryError('the delivery lane path must be physical and absolute.');
  if (!entryAt(path) && create) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
  }
  if (!entryAt(path)) return false;
  if (!isCanonicalLeadFolder(path, platform)) throw deliveryError('the delivery lane directory must be owned and private.');
  if (platform === 'win32' && !insideWindowsProfile(accountHome, path)) throw deliveryError('the delivery lane directory must be inside the user profile on Windows.');
  return true;
}

function checkedStateDirectory(path, { accountHome, excluded, platform }) {
  const posix = platform !== 'win32';
  if (!managedPath(path) || excluded.some((folder) => (posix ? beneath(path, folder) : insideFolder(path, folder)))) {
    throw deliveryError('the merge-watch state path is within a writable job or temporary directory.');
  }
  if (entryAt(path)) {
    if (!isCanonicalLeadFolder(path, platform)) throw deliveryError('the merge-watch state directory must be physical, owned and private.');
    if (!posix && !insideWindowsProfile(accountHome, path)) throw deliveryError('the merge-watch state directory must be inside the user profile on Windows.');
    return true;
  }
  if (!beneath(path, accountHome)) throw deliveryError('the missing merge-watch state directory has no verified account-state ancestor.');
  let existing = path;
  while (!entryAt(existing)) existing = dirname(existing);
  const ancestor = lstatSync(existing);
  if (!ancestor.isDirectory() || (posix && (ancestor.uid !== deliveryUid() || (ancestor.mode & 0o022) !== 0)) || realpathSync(existing) !== existing) {
    throw deliveryError('the merge-watch state ancestor must be physical and owned by this account.');
  }
  return false;
}

function optionalDeliveryRecordSnapshot(path, platform) {
  try {
    return readManagedRecordSnapshot(path, { platform });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return undefined;
    throw deliveryError('a delivery record is unreadable or is not an owned private file.');
  }
}

const optionalDeliveryRecord = (path, platform) => optionalDeliveryRecordSnapshot(path, platform)?.value;

function writeDeliveryRecord(path, value) {
  writeFileSync(path, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
}

function validDeliveryProcess(value) {
  return hasKeys(value, 'pid,start') && positiveNumber(value.pid) && typeof value.start === 'string' && /^\d+$/.test(value.start);
}

function validDeliveryReceipt(receipt, { id, repo, slug, watchDigest }) {
  return hasKeys(receipt, 'base,branch,card,head,holder,pr,repo,repositoryId,watchDigest')
    && receipt.repositoryId === id && typeof receipt.repo === 'string' && DELIVERY_REPO.test(receipt.repo)
    && (repo === undefined ? receipt.repo.toLowerCase() === slug.toLowerCase() : receipt.repo === repo) && positiveNumber(receipt.card) && positiveNumber(receipt.pr)
    && receipt.branch === `job/${receipt.card}` && typeof receipt.base === 'string' && /^\S+$/.test(receipt.base)
    && typeof receipt.head === 'string' && DELIVERY_HEAD.test(receipt.head) && validDeliveryProcess(receipt.holder)
    && typeof receipt.watchDigest === 'string' && DELIVERY_DIGEST.test(receipt.watchDigest) && receipt.watchDigest === watchDigest;
}

function exactDeliveryPull(gh, repo, { pr, head, branch, base }) {
  const reply = JSON.parse(gh(['pr', 'view', '--repo', `github.com/${repo}`, String(pr), '--json', DELIVERY_PR_FIELDS]));
  const request = reply?.autoMergeRequest;
  const timestamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const mergeOid = reply?.mergeCommit?.oid;
  if (!reply || reply.number !== pr || reply.url !== `https://github.com/${repo}/pull/${pr}`
    || reply.headRefName !== branch || reply.headRefOid !== head || !DELIVERY_HEAD.test(head) || reply.baseRefName !== base
    || reply.isCrossRepository !== false || typeof reply.isDraft !== 'boolean' || !['OPEN', 'MERGED', 'CLOSED'].includes(reply.state)
    || !(request === null || (timestamp(request?.enabledAt) && typeof request?.enabledBy?.login === 'string'
      && /^[A-Za-z0-9-]+$/.test(request.enabledBy.login) && ['MERGE', 'SQUASH', 'REBASE'].includes(request.mergeMethod)))
    || (reply.state === 'MERGED' && (!timestamp(reply.mergedAt) || typeof mergeOid !== 'string' || !DELIVERY_HEAD.test(mergeOid)))) {
    throw deliveryError('GitHub could not confirm the exact pull request on its checked head.');
  }
  return reply;
}

async function deliveryPause(sleep, ms, signal) {
  signal.throwIfAborted();
  await sleep(ms, undefined, { signal });
  signal.throwIfAborted();
}

// The cleanup a retained watcher record of `receipt` still needs. A pinned Claude caller gets the repair-first order,
// with the owner route, for a commit that cannot be read, as a separate alternative naming the record's watch-state directory.
function retainedWatchCleanup(receipt, { pinned, watchStateDir }) {
  const target = `${receipt.repo}#${receipt.pr}`;
  const needed = `previous pull request ${target} still needs its merge-watch cleanup.`;
  if (!pinned) return `${needed} In the original job run \`node scripts/merge-watch.mjs ${receipt.pr}\` once its old watch has ended.`;
  return `${needed} Recover in this order: 1. resume its job, which repairs the snapshot of that job's workflow version; `
    + `2. while ${target} is still open, in that job run \`gh pr ready ${receipt.pr} --undo\`; `
    + `3. there run \`node "$FABRAIK_WORKFLOW_ROOT/scripts/merge-watch.mjs" ${receipt.pr}\` until no record is retained; `
    + '4. only then remove its records and start a new job. '
    + 'Only when that job\'s workflow version cannot be read, take the owner route instead: '
    + `1. confirm the repository ${receipt.repo} and the original watch-state directory ${watchStateDir}, which this record was read from; `
    + `2. on GitHub convert ${target} to draft, turn off its auto-merge and remove its forwarding hook; `
    + '3. wait for the old watch to end; '
    + `4. from the root checkout, with XDG_STATE_HOME=${dirname(watchStateDir)} so that directory is the state directory, run \`node scripts/merge-watch.mjs ${receipt.pr}\`; `
    + '5. confirm the original record file is absent before removing the predecessor.';
}

function checkedDeliveryWatch(receipt, context) {
  try {
    return context.watchStatus(receipt.repo);
  } catch {
    throw deliveryError(retainedWatchCleanup(receipt, context));
  }
}

const unverifiedPreviousDeliveryPull = (target) => deliveryError(`GitHub could not confirm the exact previous pull request ${target} on its recorded head. Check that pull request in its original job before retrying delivery.`);

function checkedPreviousDeliveryPull({ pull }, receipt) {
  try {
    return pull(receipt);
  } catch {
    throw unverifiedPreviousDeliveryPull(`${receipt.repo}#${receipt.pr}`);
  }
}

// A hosted pull request and a checked local watcher record are separate prerequisites for letting the next job publish.
async function settleDeliveryReceipt(context, receipt) {
  const { label, assertLive, waitTo, now } = context;
  const target = `${receipt.repo}#${receipt.pr}`;
  let awaitedCleanup = false;
  const cleanup = async () => {
    const status = () => checkedDeliveryWatch(receipt, context);
    const retained = () => deliveryError(retainedWatchCleanup(receipt, context));
    const live = status();
    if (live === undefined) return;
    if (!live || awaitedCleanup) throw retained();
    awaitedCleanup = true;
    await label('waiting', { repo: receipt.repo, pr: receipt.pr, reason: DELIVERY_CLEANUP });
    const deadline = now() + DELIVERY_CLEANUP_MS;
    do {
      await waitTo(Math.min(deadline, now() + DELIVERY_PROBE_MS));
      const remaining = status();
      if (remaining === undefined) return;
      if (!remaining) break;
    } while (now() < deadline);
    throw retained();
  };

  await cleanup();
  const anchor = now();
  for (let check = 0; ; check += 1) {
    await assertLive();
    const previous = checkedPreviousDeliveryPull(context, receipt);
    if (previous.state === 'MERGED' || previous.state === 'CLOSED' || (previous.isDraft && previous.autoMergeRequest === null)) {
      await cleanup();
      return previous.state;
    }
    if (previous.isDraft || previous.autoMergeRequest === null) {
      throw unverifiedPreviousDeliveryPull(target);
    }
    if (check === 0) {
      await label('waiting', { repo: receipt.repo, pr: receipt.pr, reason: `Waiting for GitHub to settle previous pull request ${target}.` });
    }
    const window = SETTLE_AFTER_MS[SETTLE_AFTER_MS.length - 1];
    await waitTo(anchor + (SETTLE_AFTER_MS[check] ?? window * (check - SETTLE_AFTER_MS.length + 2)));
  }
}

// Compare inode identities as bigints, including the identity returned with a managed record snapshot.
const recordAt = (path) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const sameDeliveryInode = (first, second) => first && second && first.dev === second.dev && first.ino === second.ino;
// The record lock beside a readiness record, named from its inode so that a replacement record has no holder.
const recordLockPath = (folder, record) => join(folder, `ready-${record.dev}-${record.ino}.lock`);

function requireExitedDeliveryHolder({ pid, start }, { signalProcess, readProcessStart }) {
  const unverified = () => deliveryError('could not verify that the previous delivery holder exited.');
  try {
    signalProcess(pid, 0);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ESRCH') return;
    throw unverified();
  }
  let current;
  try {
    current = readProcessStart(pid);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException | null | undefined} */ (error)?.code === DELIVERY_PROCESS_EXITED) return;
    throw unverified();
  }
  if (typeof current !== 'string' || !/^\d+$/.test(current)) throw unverified();
  if (current === start) throw deliveryError('the previous delivery holder is still running.');
}

async function withReceiptWriteLock({ lane, receiptLockPath, signal }, work) {
  if (!lane(false)) throw deliveryError('the delivery lane is unavailable.');
  const lock = await lockLeadFile(receiptLockPath, { waitMs: 0, signal });
  if (!lock) throw deliveryError('the delivery receipt lock is held by another command.');
  try {
    return await work(lock);
  } finally {
    lock.release();
  }
}

function checkSettledReceipt(context, prior, checkLocks) {
  checkLocks();
  if (!context.lane(false)) throw deliveryError('the delivery lane is unavailable.');
  if (checkedDeliveryWatch(prior.value, context) !== undefined) throw deliveryError(retainedWatchCleanup(prior.value, context));
  const current = context.readReceiptSnapshot();
  if (!current || !sameDeliveryInode(current, prior) || !current.bytes.equals(prior.bytes)) {
    throw deliveryError('the previous delivery receipt changed during settlement.');
  }
}

function archiveDeliveryReceipt(context, prior, checkLocks) {
  const { receiptPath, output } = context;
  if (!context.checkReceiptDirectory()) throw deliveryError('the previous delivery receipt changed during settlement.');
  const folder = mkdtempSync(`${receiptPath.slice(0, -'.json'.length)}.retired-`);
  const archive = join(folder, 'receipt.json');
  let moved = false;
  try {
    if (!checkedStateDirectory(folder, context.state)) throw deliveryError('the delivery receipt archive directory is unavailable.');
    checkSettledReceipt(context, prior, checkLocks);
    renameSync(receiptPath, archive);
    moved = true;
  } finally {
    if (!moved) rmdirSync(folder);
  }
  output.log(`Archived the previous delivery receipt at ${archive}`);
}

/**
 * @typedef {{
 *   platform?: NodeJS.Platform, accountHome?: string, lockRoot?: string, watchStateDir?: string,
 *   readProcessTable?: () => ReturnType<typeof platformProcessTable>, readProcessStart?: (pid: number) => string,
 *   signalProcess?: (pid: number, signal: 0) => void,
 * }} DeliveryState
 */

/** @param {DeliveryState} overrides */
function deliveryStorage(overrides) {
  const {
    platform = process.platform, accountHome = userInfo().homedir,
    lockRoot = platform === 'win32' ? win32.join(accountHome, 'AppData', 'Local', 'fabraik-delivery') : `/tmp/fabraik-delivery-${userInfo().uid}`,
    watchStateDir = defaultStateDir(), readProcessTable = () => platformProcessTable(platform),
    readProcessStart = (target) => deliveryProcessStart(target, platform), signalProcess = process.kill,
  } = overrides;
  return { platform, accountHome, lockRoot, watchStateDir, readProcessTable, readProcessStart, signalProcess,
    excludeSystemTemp: overrides.accountHome === undefined && platform !== 'win32' };
}

function deliveryRecordContext({ id, repo, slug, inventory, storage, watchPresenceOnly = false }) {
  const { platform, accountHome, lockRoot, watchStateDir, excludeSystemTemp, readProcessTable } = storage;
  const windows = platform === 'win32';
  if (!managedPath(accountHome) || realpathSync(accountHome) !== accountHome || (!windows && lstatSync(accountHome).uid !== deliveryUid())) {
    throw deliveryError('the operating-system account home could not be verified.');
  }
  const excluded = [lockRoot, ...inventory.map(({ path }) => path)];
  if (excludeSystemTemp) excluded.push('/tmp', '/var/tmp', '/dev/shm');
  const state = { accountHome, excluded, platform };
  const joinPath = windows ? win32.join : join;
  const receiptFolder = joinPath(accountHome, '.local', 'state', 'fabraik-merge-watch');
  const key = sha256(id);
  const laneFolder = joinPath(lockRoot, key);
  const lane = (create) => checkedLaneDirectory(lockRoot, create, state) && checkedLaneDirectory(laneFolder, create, state);
  const lockPath = joinPath(laneFolder, 'delivery.lock');
  const receiptLockPath = joinPath(laneFolder, 'receipt-write.lock');
  const readyPath = joinPath(laneFolder, 'ready.json');
  const receiptPath = joinPath(receiptFolder, `delivery-${key}.json`);
  const watchDigest = sha256(watchStateDir);
  const checkReceiptDirectory = () => checkedStateDirectory(receiptFolder, state);
  const checkWatchDirectory = () => checkedStateDirectory(watchStateDir, state);
  checkWatchDirectory();
  const contextRecord = { id, repo, slug, watchDigest };
  const readReceiptSnapshot = () => {
    if (!checkReceiptDirectory()) return undefined;
    const record = optionalDeliveryRecordSnapshot(receiptPath, platform);
    if (record !== undefined && !validDeliveryReceipt(record.value, contextRecord)) {
      throw deliveryError('the previous delivery receipt does not match the verified repository and merge-watch state context.');
    }
    return record;
  };
  const readReceipt = () => readReceiptSnapshot()?.value;
  const watchStatus = (name) => {
    if (!checkWatchDirectory()) return undefined;
    if (watchPresenceOnly) return entryAt(watchRecordPath(watchStateDir, name)) ? true : undefined;
    return coordinatedWatchIsLive(watchStateDir, name, readProcessTable, platform);
  };
  return { state, lane, lockPath, receiptLockPath, readyPath, receiptPath, watchDigest, checkReceiptDirectory,
    readReceiptSnapshot, readReceipt, watchStatus };
}

/**
 * @param {{ git: (args: string[]) => string, gh: (args: string[]) => string, log: (line: string) => void, state?: DeliveryState }} options
 * @param {() => number} apply
 */
export async function withDeliveryReceiptForUpdate({ git, gh, log, state }, apply) {
  const storage = deliveryStorage(state ?? {});
  const { platform, readProcessStart, signalProcess } = storage;
  const inventory = parseWorktreeList(git(['worktree', 'list', '--porcelain', '-z']), platform);
  if (!inventory) throw deliveryError('the Git worktree inventory could not be verified.');
  if (platform === 'win32') for (const entry of inventory) entry.path = normalize(entry.path);
  const origin = readOrigin({ git });
  const slug = deliveryOriginSlug(origin);
  if (!DELIVERY_REPO.test(slug)) throw deliveryError('the origin is not an explicit github.com repository.');
  const { id, nameWithOwner: repo } = verifyDeliveryOrigin({ git, gh, origin, slug, binding: undefined });
  const context = { ...deliveryRecordContext({ id, repo, slug, inventory, storage, watchPresenceOnly: true }), output: { log }, pinned: false,
    readProcessStart, signalProcess, watchStateDir: storage.watchStateDir };
  const requireNoReadiness = () => {
    if (context.lane(false) && entryAt(context.readyPath)) {
      throw deliveryError('a delivery readiness record still exists. Finish the reservation on its delivery host before updating.');
    }
  };
  const watcherRefusal = () => deliveryError('the merge-watch record could not be confirmed absent. Finish its cleanup on the original watch host before updating.');
  const requireNoWatcher = () => {
    let status;
    try {
      status = context.watchStatus(repo);
    } catch {
      throw watcherRefusal();
    }
    if (status !== undefined) throw watcherRefusal();
  };

  if (platform !== 'linux' && platform !== 'win32') {
    requireNoReadiness();
    if (context.checkReceiptDirectory() && entryAt(context.receiptPath)) {
      throw deliveryError('a delivery receipt still exists. Run the update on the original delivery host with its original account and state directory.');
    }
    requireNoWatcher();
    return apply();
  }

  context.lane(true);
  const lock = await lockLeadFile(context.lockPath, { waitMs: 0 });
  if (!lock) throw deliveryError('the delivery lock is held. Finish the current delivery before updating.');
  try {
    return await withReceiptWriteLock({ ...context, signal: undefined }, async (receiptLock) => {
      const checkLocks = () => {
        lock.check();
        receiptLock.check();
        requireNoReadiness();
      };
      checkLocks();
      requireNoWatcher();
      const prior = context.readReceiptSnapshot();
      if (prior) {
        const previous = exactDeliveryPull(gh, repo, prior.value);
        if (previous.state === 'OPEN') {
          throw deliveryError('the previous pull request is still open. Resolve it in its original job before updating.');
        }
        requireExitedDeliveryHolder(prior.value.holder, context);
        archiveDeliveryReceipt(context, prior, checkLocks);
      }
      return apply();
    });
  } finally {
    lock.release();
  }
}

async function holdDelivery(context) {
  const { lane, lockPath, readyPath, generation, processIdentity, signal, label, assertLive, now, waitTo, lockRecord, platform } = context;
  lane(true);
  await assertLive();
  let lock = await lockLeadFile(lockPath, { waitMs: 0, signal });
  if (lock === undefined) {
    await label('waiting', { reason: DELIVERY_CONTENTION });
    do {
      await assertLive();
      lock = await lockLeadFile(lockPath, { signal });
    } while (lock === undefined);
  }
  const temporary = `${readyPath}.${randomUUID()}`;
  let prepared;
  let ready;
  let recordFd;
  let readyLock;
  let published = false;
  try {
    await assertLive();
    if (optionalDeliveryRecord(readyPath, platform) !== undefined) unlinkSync(readyPath);
    await withReceiptWriteLock(context, async (receiptLock) => {
      lock.check();
      receiptLock.check();
      const prior = context.readReceiptSnapshot();
      if (!prior) return;
      const previous = await settleDeliveryReceipt(context, prior.value);
      await assertLive();
      requireExitedDeliveryHolder(prior.value.holder, context);
      const checkLocks = () => {
        lock.check();
        receiptLock.check();
      };
      if (previous === 'OPEN') {
        checkSettledReceipt(context, prior, checkLocks);
        if (!context.codex) unlinkSync(context.receiptPath);
      } else {
        if (previous === 'CLOSED' && checkedPreviousDeliveryPull(context, prior.value).state === 'OPEN') {
          throw deliveryError(`the previous pull request ${prior.value.repo}#${prior.value.pr} reopened during settlement. Resolve it in its original job before retrying delivery.`);
        }
        archiveDeliveryReceipt(context, prior, checkLocks);
      }
    });
    lock.check();
    await assertLive();
    const { delivery, ...terminal } = generation;
    ready = { terminal, worktree: context.worktree, process: processIdentity, origin: context.origin, repositoryId: context.id };
    writeDeliveryRecord(temporary, ready);
    prepared = recordAt(temporary);
    recordFd = openLeadFile(temporary, platform);
    const record = fstatSync(recordFd, { bigint: true });
    if (!sameDeliveryInode(record, prepared)) throw deliveryError('the delivery reservation record could not be locked.');
    // A readiness probe may still hold a leftover lock at this name, so wait while the job is live.
    do {
      await assertLive();
      readyLock = await lockRecord(recordLockPath(dirname(readyPath), record), { signal });
    } while (readyLock === undefined);
    await label('clear-waiting');
    await assertLive();
    renameSync(temporary, readyPath);
    published = true;
    for (;;) {
      checkLeadFile(recordFd, readyPath, platform);
      readyLock.check();
      await waitTo(now() + DELIVERY_PROBE_MS);
      lock.check();
    }
  } catch (error) {
    const requestedRelease = signal.aborted
      && (error === signal.reason || (error instanceof Error && error.cause === signal.reason));
    if (!published || !requestedRelease) throw error;
    await context.liveRow();
    return 0;
  } finally {
    try {
      if (published && recordFd !== undefined) {
        const owned = fstatSync(recordFd, { bigint: true });
        if (sameDeliveryInode(recordAt(readyPath), owned) && isDeepStrictEqual(optionalDeliveryRecord(readyPath, platform), ready)
          && sameDeliveryInode(recordAt(readyPath), owned)) unlinkSync(readyPath);
      } else if (sameDeliveryInode(recordAt(temporary), prepared)) {
        unlinkSync(temporary);
      }
    } finally {
      try {
        // The record lock's file stays: a probe may still be about to lock it, and a reused inode reuses it.
        readyLock?.release();
      } finally {
        try {
          if (recordFd !== undefined) closeSync(recordFd);
        } finally {
          lock.release();
        }
      }
    }
  }
}

// Claude has no binding locator. An unclassified lane is only a hint; a record for this job requires full proof.
async function localDeliveryLease({ lockRoot, accountHome, platform, worktree, generation, origin, assertLive, signal }, id) {
  const where = { accountHome, platform };
  if (!checkedLaneDirectory(lockRoot, false, where)) return undefined;
  const keys = id ? [sha256(id)] : readdirSync(lockRoot).filter((key) => DELIVERY_DIGEST.test(key));
  let match;
  for (const key of keys) {
    const folder = join(lockRoot, key);
    const readyPath = join(folder, 'ready.json');
    let original;
    let ready;
    try {
      if (!checkedLaneDirectory(folder, false, where)) continue;
      original = recordAt(readyPath);
      if (!original) continue;
      ready = optionalDeliveryRecord(readyPath, platform);
    } catch (error) {
      if (id) throw error;
      continue;
    }
    if (ready === undefined) continue;
    if (!id && (ready?.worktree !== worktree || ready?.terminal?.address !== generation.address)) continue;
    if (!hasKeys(ready, 'origin,process,repositoryId,terminal,worktree') || !validDeliveryProcess(ready.process)
      || typeof ready.repositoryId !== 'string' || !/^\S{1,256}$/.test(ready.repositoryId) || sha256(ready.repositoryId) !== key
      || typeof ready.origin !== 'string' || !isRecord(ready.terminal) || !managedPath(ready.worktree)) {
      throw deliveryError('the local delivery readiness record is invalid.');
    }
    if (!sameDeliveryRow(generation, ready.terminal) || ready.terminal.pid !== generation.pid || ready.worktree !== worktree) continue;
    if (ready.origin !== origin) throw deliveryError('the local origin changed since the delivery reservation.');
    await assertLive();
    const released = 'the original delivery process has released its reservation.';
    for (const path of [join(folder, 'delivery.lock'), recordLockPath(folder, original)]) {
      const unlocked = await lockLeadFile(path, { shared: true, waitMs: 0, create: false, signal }).catch((error) => {
        throw deliveryError(`the delivery reservation lock could not be verified: ${error.message}`);
      });
      if (unlocked !== undefined) {
        unlocked.release();
        throw deliveryError(released);
      }
    }
    if (!sameDeliveryInode(recordAt(readyPath), original) || !isDeepStrictEqual(optionalDeliveryRecord(readyPath, platform), ready)
      || !sameDeliveryInode(recordAt(readyPath), original)) throw deliveryError(released);
    if (match) throw deliveryError('more than one reservation matches this delivery job.');
    match = ready;
  }
  return match;
}

async function deliveryReadiness(context, seconds, initialDelivery) {
  const deadline = context.now() + seconds * 1_000;
  let unchanged = true;
  for (;;) {
    const row = await context.assertLive();
    if (await context.readLease()) {
      context.output.log('Delivery ready.');
      return 0;
    }
    const state = labelState(row.delivery);
    const expired = context.now() >= deadline;
    unchanged &&= row.delivery === initialDelivery;
    if (state?.phase === 'stopped' && typeof state.reason === 'string' && (!unchanged || expired)) throw deliveryError(state.reason);
    if (expired) {
      context.output.log(state?.phase === 'waiting' && typeof state.reason === 'string' ? state.reason : DELIVERY_PENDING);
      return 75;
    }
    await context.waitTo(Math.min(deadline, context.now() + DELIVERY_PROBE_MS));
  }
}

async function observeDeliveryPull(context, { pr, head, arm = false }) {
  if (arm && context.codex) throw deliveryError('only the current Claude delivery holder can arm a delivery.');
  const holder = await context.requireLease();
  const target = { pr, head, branch: `job/${context.card}`, base: context.base };
  const reply = context.pull(target);
  if (arm) {
    const { id, repo, card, watchDigest } = context;
    const receipt = { repositoryId: id, repo, card, ...target, watchDigest, holder: holder.process };
    if (reply.state !== 'OPEN' || reply.isDraft) throw deliveryError('a delivery can only be armed on the exact ready pull request.');
    // The job merges its checked head itself, so an auto-merge request, whoever queued it, could merge past that check.
    if (reply.autoMergeRequest !== null) throw deliveryError('a delivery can only be armed on a pull request with no auto-merge request.');
    await withReceiptWriteLock(context, async (lock) => {
      await context.requireLease(holder);
      lock.check();
      if (!context.checkReceiptDirectory()) {
        mkdirSync(dirname(context.receiptPath), { recursive: true, mode: 0o700 });
        context.checkReceiptDirectory();
      }
      try {
        writeDeliveryRecord(context.receiptPath, receipt);
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
        const prior = context.readReceipt();
        // The same holder rearming the same pull request on a repaired head replaces its own receipt.
        if (!isDeepStrictEqual(prior, receipt)) {
          if (!isDeepStrictEqual({ ...prior, head }, receipt)) throw deliveryError('another armed pull request still owns the delivery receipt.');
          const temporary = `${context.receiptPath}.${randomUUID()}`;
          writeDeliveryRecord(temporary, receipt);
          if (!isDeepStrictEqual(context.readReceipt(), prior)) {
            unlinkSync(temporary);
            throw deliveryError('the armed delivery receipt changed.');
          }
          lock.check();
          renameSync(temporary, context.receiptPath);
        }
      }
      await context.requireLease(holder);
    });
  }
  if (reply.state === 'CLOSED') throw deliveryError('GitHub confirmed that the pull request closed without merging.');
  await context.requireLease(holder);
  await context.label(reply.state === 'MERGED' ? 'merged' : 'open', { repo: context.repo, pr });
  return 0;
}

async function watchHeldDelivery(context, pr) {
  const holder = await context.requireLease();
  const receipt = context.readReceipt();
  if (context.codex || !receipt || receipt.pr !== pr || receipt.card !== context.card || !isDeepStrictEqual(receipt.holder, holder.process)) {
    throw deliveryError('the exact pull request is not armed by the current Claude delivery holder.');
  }
  const { repo } = receipt;
  const check = async () => {
    await context.requireLease(holder);
    if (!isDeepStrictEqual(context.readReceipt(), receipt)) throw deliveryError('the armed delivery receipt changed.');
  };
  // Loss of the holder follows the watch's ordinary stop path, which owns forwarder and hook cleanup.
  const monitor = async () => {
    try {
      for (;;) {
        await context.waitTo(context.now() + DELIVERY_PROBE_MS);
        await check();
      }
    } catch (error) {
      return reasonOf(error);
    }
  };
  const beforeForward = async () => {
    await check();
    const verified = context.verifyOrigin();
    if (verified.id !== holder.repositoryId || verified.nameWithOwner !== repo) {
      throw deliveryError('GitHub did not confirm the armed repository.');
    }
    await check();
  };
  let watchReason;
  const result = await context.watch(String(pr), {
    output: { error: (line) => context.output.error(line), log: (line) => { watchReason = line; } },
    ghExec: context.ghRead, now: context.now, untilSignal: monitor, stateDir: context.watchStateDir,
    coordinated: { repo, beforeForward, head: receipt.head },
  });
  if (result !== 0) throw deliveryError(watchReason ?? 'the merge watch did not complete.');
  await check();
  if (context.watchStatus(repo) !== undefined) throw deliveryError('the merge watch record still needs cleanup.');
  if (context.pull(receipt).state !== 'OPEN') throw deliveryError('GitHub has not confirmed that the exact pull request is still open on its armed head.');
  await context.requireLease(holder);
  await context.label('open', { repo, pr });
  context.output.log(watchReason ?? `required checks passed on ${receipt.head}`);
  return 0;
}

/** @typedef {{ mode: 'hold' } | { mode: 'watch', pr: number } | { mode: 'pr', pr: number, head: string, arm: boolean } | { mode: 'ready', seconds: number }} DeliveryForm */

// The shared launcher supplies its watcher callback. State overrides are in-process fixture seams only.
export async function runDelivery(/** @type {DeliveryForm} */ options, dependencies) {
  const {
    cwd = process.cwd(), gitExec: git = (args) => execFileSync('git', args, { cwd, env: gitEnvironment(), encoding: 'utf8', stdio: 'pipe', timeout: 15_000 }),
    hc = herdrCommand('hc', 5_000), env = process.env, ghExec: gh, ghRead, output, watch,
    pid = process.pid, now = Date.now, sleep = delay,
    readLiveCodexBinding: liveBinding = readLiveCodexBinding, readDeliveryLease = localDeliveryLease, untilSignal = () => new Promise(() => {}),
  } = dependencies;
  const storage = deliveryStorage(dependencies);
  const { platform, accountHome, lockRoot, watchStateDir, readProcessTable, readProcessStart, signalProcess } = storage;
  const controller = new AbortController();
  const { signal } = controller;
  let label;
  try {
    const windows = platform === 'win32';
    if (platform !== 'linux' && !windows) throw deliveryError('coordinated delivery requires Linux.');
    const address = env.HC_TERMINAL_ID;
    if (!LOCAL_HERDR_TERMINAL.test(address ?? '')) throw deliveryError('HC_TERMINAL_ID must name the local Herdr job.');
    const terminal = () => readRecord(hc, address, 'verify the delivery job', (value) => value);
    const live = await terminal();
    const generation = deliveryGeneration(live);
    const labels = generation.labels;
    const codex = labels['fabraik.runtime'] === 'codex';
    // Only a Claude Code job delivers on Windows.
    if (codex && windows) throw deliveryError('coordinated delivery requires Linux.');
    const card = Number(labels['fabraik.card']);
    const runStart = labels['fabraik.runstart'];
    if (live?.state !== 'live' || generation.address !== address || !positiveNumber(generation.pid)
      || !positiveNumber(generation.created_ms) || labels['fabraik.role'] !== 'job'
      || !/^[1-9]\d*$/.test(labels['fabraik.card'] ?? '') || !positiveNumber(card)
      || !RUN_START.test(runStart ?? '') || !Number.isFinite(Date.parse(runStart))
      || (codex ? labels['fabraik.session'] !== undefined : labels['fabraik.runtime'] !== undefined || !V4_UUID.test(labels['fabraik.session'] ?? ''))) {
      throw deliveryError('Herdr could not verify the live job generation.');
    }
    // Git and Herdr print Windows paths with forward slashes; compare them in the host's own form.
    const hostPath = (path) => windows && typeof path === 'string' ? normalize(path) : path;
    const worktree = hostPath(git(['rev-parse', '--show-toplevel']).trim());
    const inventory = parseWorktreeList(git(['worktree', 'list', '--porcelain', '-z']))?.map((entry) => Object.assign(entry, { path: hostPath(entry.path) }));
    const root = dependencies.root ?? inventory?.[0]?.path;
    if (!inventory || !managedPath(root) || realpathSync(root) !== root || root !== inventory[0].path
      || !managedPath(worktree) || worktree !== realpathSync(cwd)
      || inventory.filter((entry) => entry.path === worktree && entry.branch === `refs/heads/job/${card}`).length !== 1
      // Herdr keeps cwd as the launch folder; on Linux only the live Claude foreground shows the worktree the job entered,
      // and on Windows the delivery's process chain proves the job instead.
      || (codex ? generation.cwd !== root
        : (!sameLaunchFolder(generation.cwd, root, platform) && !sameLaunchFolder(generation.cwd, worktree, platform))
          || (windows ? !windowsJobClaude(readProcessTable(), pid, live.foreground?.pid)
            : live.foreground?.name !== 'claude' || live.foreground.cwd !== worktree))) {
      throw deliveryError('the native job does not match its registered physical worktree.');
    }

    const pinned = !codex && env.FABRAIK_COORDINATED_JOB === '1';
    // A pinned caller's label keeps its whole reason, so the readiness check that reports it never cuts the recovery short.
    label = async (phase, details = {}, stopped = false) => {
      let terminalRow;
      try {
        terminalRow = await terminal();
      } catch (error) {
        if (stopped) return;
        throw error;
      }
      const current = deliveryGeneration(terminalRow);
      if (!sameDeliveryRow(generation, current) || (!stopped && (terminalRow?.state !== 'live' || current.pid !== generation.pid))) {
        if (stopped) return;
        throw deliveryError('the Herdr job generation changed.');
      }
      const currentPhase = labelState(current.delivery)?.phase;
      if (stopped && currentPhase === 'merged') return;
      if (phase === 'waiting' && currentPhase !== undefined && currentPhase !== 'waiting' && currentPhase !== 'stopped') return;
      if (phase === 'clear-waiting' && currentPhase !== 'waiting') return;
      const { reason, ...target } = details;
      const value = { phase, ...target, ...(reason && { reason: pinned ? oneLine(reason) : oneLine(reason).slice(0, 500) }) };
      const marked = await hc(['label', address, `${DELIVERY_LABEL}=${phase === 'clear-waiting' ? '' : JSON.stringify(value)}`]);
      if (marked.code !== 0) throw deliveryError('Herdr could not update the current delivery label.');
    };

    // A coordinated Claude job, the only kind Herdr pins to a workflow version, verifies that version, drift included,
    // at the head of its reserve and readiness routes, before any lane, lock or lease access.
    if (pinned && (options.mode === 'hold' || options.mode === 'ready')) verifyJobPin({ env, cwd: root, drift: true });

    const origin = readOrigin({ git });
    const slug = deliveryOriginSlug(origin);
    if (!DELIVERY_REPO.test(slug)) throw deliveryError('the origin is not an explicit github.com repository.');
    const binding = codex ? await liveBinding({ root, hc }) : undefined;
    if (binding && (binding.card !== card || binding.runStart !== runStart
      || binding.terminalAddress !== address || binding.terminalCreatedMs !== generation.created_ms
      || binding.parentAddress !== generation.parent || binding.threadId !== env.CODEX_THREAD_ID)) {
      throw deliveryError('the live Codex binding does not match the delivery job.');
    }
    const verifyOrigin = () => verifyDeliveryOrigin({ git, gh, origin, slug, binding });

    const processIdentity = { pid, start: readProcessStart(pid) };
    const liveRow = async () => {
      const current = await terminal();
      const row = deliveryGeneration(current);
      if (current?.state !== 'live' || !sameDeliveryRow(generation, row) || row.pid !== generation.pid || !sameDeliveryProcess(processIdentity, readProcessStart)) {
        throw deliveryError('the original delivery process or Herdr job is no longer live.');
      }
      return row;
    };
    const assertLive = async () => {
      signal.throwIfAborted();
      const row = await liveRow();
      signal.throwIfAborted();
      return row;
    };
    const waitTo = async (deadline) => {
      while (now() < deadline) {
        await deliveryPause(sleep, Math.min(DELIVERY_PROBE_MS, deadline - now()), signal);
        await assertLive();
      }
    };
    if (options.mode !== 'pr') {
      void untilSignal().then((name) => controller.abort(deliveryError(`stopped by ${name}.`)));
    }
    const leaseContext = { lockRoot, accountHome, platform, worktree, generation, origin, assertLive, signal };
    if (options.mode === 'ready') {
      const readLease = () => readDeliveryLease(leaseContext, binding?.repositoryId);
      return await deliveryReadiness({ now, output, assertLive, waitTo, readLease }, options.seconds, generation.delivery);
    }

    if (options.mode === 'hold') {
      await assertLive();
      await label('waiting', { reason: DELIVERY_PENDING });
    }
    let id;
    let repo;
    let base;
    if (options.mode === 'watch') {
      if (codex) throw deliveryError('only the current Claude delivery holder can start an armed merge watch.');
      const local = await readDeliveryLease(leaseContext, undefined);
      if (!local) throw deliveryError('the current job has no matching live delivery reservation.');
      id = local.repositoryId;
    } else {
      const verified = verifyOrigin();
      ({ id, nameWithOwner: repo, defaultBranch: base } = verified);
    }

    const records = deliveryRecordContext({ id, repo, slug, inventory, storage });
    const requireLease = async (expected) => {
      const ready = await readDeliveryLease(leaseContext, id);
      if (!ready || (expected && !isDeepStrictEqual(ready, expected))) throw deliveryError('the current job has no matching live delivery reservation.');
      return ready;
    };
    const pull = (target) => exactDeliveryPull(gh, target.repo ?? repo, target);
    const context = { ...records, id, base, repo, card, codex, worktree, generation, origin, processIdentity, signal,
      label, assertLive, liveRow, waitTo, requireLease, readProcessStart, signalProcess,
      output, pull, now, watch, gh, ghRead, verifyOrigin, watchStateDir, pinned, platform, lockRecord: dependencies.lockRecord ?? lockLeadFile };
    if (options.mode === 'hold') return await holdDelivery(context);
    if (options.mode === 'pr') return await observeDeliveryPull(context, options);
    return await watchHeldDelivery(context, options.pr);
  } catch (error) {
    const reason = deliveryError(reasonOf(error)).message;
    if (label && options.mode !== 'ready') {
      try {
        await label('stopped', { reason }, true);
      } catch (markError) {
        output.error(reasonOf(markError));
      }
    }
    output.log(reason);
    return 1;
  } finally {
    controller.abort(deliveryError('the delivery command ended.'));
  }
}
