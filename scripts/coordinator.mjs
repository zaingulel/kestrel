#!/usr/bin/env node
// coordinator.mjs: the tools of a project's coordinator, run from the repository root.
//
//   node scripts/coordinator.mjs open --login <GitHub login> [--runtime <claude|codex|antigravity>]
//   node scripts/coordinator.mjs open --runtime <claude|codex|antigravity>
//   node scripts/coordinator.mjs cards [--project <name>] --login <GitHub login>
//   node scripts/coordinator.mjs unfinished [--project <name>] --login <GitHub login>
//   node scripts/coordinator.mjs start [--project <name>] <card> --login <GitHub login> [--runtime <claude|codex>] [--model <model> --effort <effort>]
//   node scripts/coordinator.mjs follow-main [--project <name>] <local-oid> <fetched-oid>
//   node scripts/coordinator.mjs bind-job
//   node scripts/coordinator.mjs forward [--project <name>]
//   node scripts/coordinator.mjs forward-watch --coordinator <address> --space <space id>
//   node scripts/coordinator.mjs launch --runtime <claude|antigravity> --login <GitHub login> --model <model> --effort <effort>
//   node scripts/coordinator.mjs launch --runtime codex --login <GitHub login>
//   node scripts/coordinator.mjs launch-job [NAME=value...] <program> [argument...]
//   node scripts/coordinator.mjs wake
//
// `--project <name>`, run from a home, acts for its enrolled project `name`, resolved from `.agents/home-projects.json` in the
// home's integration checkout (localHomeProject, scripts/lib/home-project.mjs), with no GitHub read beyond the board identity
// `cards`, `unfinished` and `start` read: on that project's clone, board and space, under the home's own Coordinator, with
// the home's copy of this command. `start` then refuses while the project's own space runs a Coordinator, and refuses a Codex job.
//
// `wake` types one fixed line into the project's live coordinator through `hc send`, with no tracker request. `open`
// opens the coordinator as a Coordinator tab in the project's Herdr space. The Herdr chooser's login-less route uses the
// signed-in GitHub login. `cards` prints the startable Ready cards in build order.
// `unfinished` prints each job whose card has a local branch job/N, a job worktree or an open draft pull request,
// one `#N <verdict>: <detail>` line in card order: running, held, elsewhere, stopped or continue. `start` starts card <card>'s job as a
// kept runtime session running the resume skill, in its own tab `job <card>`, as an hc child of the terminal it runs in.
// A fresh job uses the requested runtime, else its named model's runtime, else the live Coordinator's runtime, except under
// an Antigravity Coordinator, where it runs Claude Code, or Codex where Claude Code is not installed. It runs on a named
// model and effort, else Claude on fetched main's coordinator model and effort (opus at medium where that coordinator is
// Antigravity) and Codex on its own settings. An existing session or live stopped job keeps its runtime and its recorded model and effort. Codex requires
// verified native hooks and a versioned mise install.
// `start` refuses a card whose job session
// still runs, an unfinished job whose verdict is not continue or stopped, and one that would take more running places than the
// cap allows: a job waiting on the owner takes none.
// Where the card's job terminal is kept but its Claude is gone, as after a restart, `start` resumes the recorded session from
// its transcript under {CLAUDE_CONFIG_DIR or ~/.claude}/projects, or prints why it cannot and starts nothing.
// `follow-main` takes the cap lock to fast-forward the sole Coordinator's clean, idle project root at the stated full
// commit IDs. It reports one line and exits 0 when advanced or already current, 1 when unavailable or unauthorized,
// 2 for invalid arguments (usage on stderr), or 7 for a verified hold.
// `cards`, `unfinished` and `start` read GitHub through `ghExec`; when GitHub refuses a read for quota they make no further read,
// print `GitHub refused a coordinator tracker read for quota; repeat it after <ISO>.` and end with exit 6, without waiting or
// repeating. `bind-job` reads back the host's binding for the current Codex Herdr job. `forward-watch` types into coordinator
// <address>, through `hc send`, one fixed line each time a job of space <space id> that an earlier coordinator started
// becomes blocked, done or error, or finishes, with no tracker request; it prints `forward-ready` once watching and ends
// once no such job is live. `forward`, run from the sole Coordinator, starts `forward-watch` for it as its child in tab
// `job notes` while a job of an earlier coordinator is live, and otherwise closes the tabs of the finished forwarders it
// removes and starts nothing. `launch` runs the coordinator in this terminal, the program a Windows Coordinator tab runs, and
// ends with the runtime's exit status, or 1 where the runtime did not run or a signal ended it. `launch-job` runs <program> in this
// terminal with the leading NAME=value words set in its environment, the command a Windows job tab runs, and ends the same way.
//
// Exit 0 done; for `unfinished`, the list is complete. 1: it could not (the reason is on stdout); for `unfinished`, a read failed
// and the unfinished jobs are unknown, with no verdict printed; for `forward-watch`, a Herdr read, record or send failed, or
// `hc events` ended before Herdr subscribed or while a job of an earlier coordinator was still live; for `forward`, it is not
// run from the sole Coordinator, a Herdr read or change failed, its earlier forwarder stopped with a failure, or the watch
// never showed `forward-ready`. 3: the Herdr add-on is off on fetched main. 4: `wake` found no
// coordinator to wake (the reason is on stdout). 5: a Coordinator tab is already open. 6: GitHub refused a tracker read for quota
// (`cards`, `unfinished`, `start`): the line names the reset, and nothing was listed or started. 2: any other argument shape, refused
// before any call with the usage line on stderr.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { configuredTracker } from './lib/board-markdown.mjs';
import { gitEnvironment, MANIFEST_PATH, readManifest } from './lib/factory-sync.mjs';
import { isGitHubLogin, readGitHubLogin, runGh } from './lib/gh-exec.mjs';
import { coordinatedHomeProjects, localHomeProject } from './lib/home-project.mjs';
import { defaultRunner } from './lib/merge-evidence.mjs';
import { gitExecutable } from './lib/posix-shell.mjs';
import { codexBindingPath, ENVIRONMENT_WORD, followMain, forwardNotes, FULL_COMMIT, herdrCommand, launchCoordinator, launchJob, listCards, listUnfinished, openCoordinator, readCodexBinding, readLiveCodexBinding, requireVersionedCodex, startForwarder, startJob, wakeCoordinator } from './lib/coordinator.mjs';
import { capLock, readCap } from './lib/cap-lock.mjs';
import { isCanonicalLeadFolder } from './lib/pre-approved-run.mjs';
import { COORDINATOR_RUNTIMES, EFFORT_LEVELS, LOCAL_HERDR_TERMINAL, MODEL_NAME, readJobChoice, RUNTIMES } from './lib/runtimes.mjs';
import { repositoryRoot } from './pre-approved-run.mjs';

const USAGE = 'usage: node scripts/coordinator.mjs open --login <GitHub login> [--runtime <claude|codex|antigravity>] | open --runtime <claude|codex|antigravity> | cards [--project <name>] --login <GitHub login> | unfinished [--project <name>] --login <GitHub login> | start [--project <name>] <card> --login <GitHub login> [--runtime <claude|codex>] [--model <model> --effort <effort>] | follow-main [--project <name>] <local-oid> <fetched-oid> (0 advanced/current, 1 unavailable/unauthorized, 2 invalid usage, 7 verified hold) | bind-job | forward [--project <name>] | forward-watch --coordinator <address> --space <space id> | launch --runtime <claude|antigravity> --login <GitHub login> --model <model> --effort <effort> | launch --runtime codex --login <GitHub login> | launch-job [NAME=value...] <program> [argument...] | wake';
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const CARD = /^[1-9]\d*$/;
const SPACE = /^[A-Za-z0-9_-]+$/;
// The subcommands a home runs for an enrolled project, which take `--project <name>` straight after the subcommand.
const PROJECT_COMMANDS = ['start', 'cards', 'unfinished', 'forward', 'follow-main'];
const CODEX_HOOK_CONFIG = '.codex/hooks.json';
const CODEX_GIT_GUARD = '.codex/hooks/block-unsafe-git.mjs';
const CODEX_QUESTION_HOOK = '.codex/hooks/owner-menu.mjs';

function installedFile(root, path) {
  const file = join(root, path);
  if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw new Error(`${path} must be a canonical regular file`);
  return file;
}

function readNativeExecutable(pid) {
  try {
    const processExecutable = `/proc/${pid}/exe`;
    const executable = readlinkSync(processExecutable);
    if (!isAbsolute(executable) || basename(executable) !== 'codex') {
      throw new Error('the responding app-server is not a native codex process; a launcher wrapper can hide it');
    }
    const { dev, ino } = statSync(processExecutable, { bigint: true });
    const verifyExecutable = () => {
      const message = 'the native Codex executable generation changed or its canonical path is unavailable';
      try {
        const file = lstatSync(executable, { bigint: true });
        if (file.isFile() && realpathSync.native(executable) === executable && file.dev === dev && file.ino === ino) return;
      } catch (cause) {
        throw new Error(message, { cause });
      }
      throw new Error(message);
    };
    verifyExecutable();
    return { executable, verifyExecutable };
  } catch (error) {
    return new Error(`unverified native Codex executable identity: ${/** @type {Error} */ (error).message}`);
  }
}

// This connection only initializes and makes one read request. It never starts a thread or a turn.
/** @param {'hooks/list' | 'thread/items/list'} request
 * @param {{ cwds: string[] } | { threadId: string, limit: number }} params
 * @returns {Promise<{ reply: { data?: unknown, nextCursor?: unknown }, identity: ReturnType<typeof readNativeExecutable> }>} */
async function readNativeAppServer(root, request, params, executable = 'codex') {
  const child = spawn(executable, ['app-server', '--listen', 'stdio://'], { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  const exitCause = ({ code, signal }) => `app-server exited with ${signal ?? `code ${code}`}`;
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  let timer;
  let result;
  let killed;
  try {
    result = await new Promise((resolve, reject) => {
      let method = 'initialize';
      let id = 1;
      let buffered = '';
      let bytes = 0;
      const decoder = new TextDecoder('utf-8', { fatal: true });
      timer = setTimeout(() => reject(new Error(`app-server timed out waiting for ${method}`)), 5_000);
      child.once('error', reject);
      child.stdin.on('error', reject);
      child.stdout.on('error', reject);
      void closed.then((exit) => reject(new Error(`${exitCause(exit)} while waiting for ${method}`)));
      child.stdout.on('data', (chunk) => {
        try {
          bytes += chunk.length;
          if (bytes > 1024 * 1024) throw new Error(`app-server ${request === 'hooks/list' ? 'hook inventory' : 'claim history'} exceeded 1 MiB`);
          const lines = (buffered + decoder.decode(chunk, { stream: true })).split('\n');
          buffered = lines.pop() ?? '';
          for (const line of lines) {
            const message = JSON.parse(line);
            if (typeof message?.method === 'string' && !('id' in message)) continue;
            if (message?.id !== id || typeof message.method !== 'undefined') throw new Error(`app-server returned an unexpected ${method} response`);
            if ('error' in message) throw new Error(`app-server ${method} failed with code ${message.error?.code ?? 'unknown'}`);
            const reply = message.result;
            if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new Error(`app-server ${method} returned no result object`);
            if (method === request) {
              resolve({ reply, identity: readNativeExecutable(child.pid) });
              return;
            }
            if (![reply.userAgent, reply.codexHome, reply.platformFamily, reply.platformOs].every((value) => typeof value === 'string' && value)) {
              throw new Error('app-server initialize returned incomplete server information');
            }
            method = request;
            id = 2;
            send({ method: 'initialized' });
            send({ id, method, params });
          }
        } catch (error) {
          reject(error);
        }
      });
      send({ id, method, params: { clientInfo: { name: request === 'hooks/list' ? 'fabraik-hook-inspection' : 'fabraik-claim-history', version: '1' }, capabilities: { experimentalApi: true } } });
    });
  } finally {
    clearTimeout(timer);
    child.stdin.destroy();
    child.stdout.destroy();
    killed = child.kill('SIGKILL');
    await closed;
  }
  const exit = await closed;
  if (exit.code !== 0 && !(killed && exit.signal === 'SIGKILL')) throw new Error(exitCause(exit));
  return result;
}

/** @returns {Promise<import('./lib/coordinator.mjs').CodexHookPreflight>} */
async function checkCodexHooks({ root }) {
  try {
    if (process.platform !== 'linux') throw new Error('Codex Herdr jobs require Linux');
    if (realpathSync(root) !== root) throw new Error('the integration root is not canonical');
    installedFile(root, MANIFEST_PATH);
    const { entries } = readManifest(root);
    for (const path of [CODEX_HOOK_CONFIG, CODEX_GIT_GUARD, CODEX_QUESTION_HOOK]) {
      const file = installedFile(root, path);
      const entry = entries.find((candidate) => candidate.path === path);
      if (!entry || 'region' in entry) throw new Error(`${path} has no whole-file entry in ${MANIFEST_PATH}`);
      if (createHash('sha256').update(readFileSync(file)).digest('hex') !== entry.sha256) throw new Error(`${path} differs from ${MANIFEST_PATH}`);
    }
    const { reply: { data }, identity } = await readNativeAppServer(root, 'hooks/list', { cwds: [root] });
    if (!Array.isArray(data) || data.length !== 1 || data[0]?.cwd !== root) throw new Error('hooks/list did not report exactly the integration root');
    const { hooks, errors } = data[0];
    if (!Array.isArray(hooks) || !Array.isArray(errors)) throw new Error('hooks/list returned an incomplete inventory');
    if (errors.length > 0) throw new Error('hooks/list could not read every configured hook');

    const projectSource = join(root, CODEX_HOOK_CONFIG);
    const expected = [
      { label: 'project Bash guard', key: `${projectSource}:pre_tool_use:0:0`, sourcePath: projectSource, source: 'project', eventName: 'preToolUse',
        matcher: 'Bash', command: 'node "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.codex/hooks/block-unsafe-git.mjs"' },
      { label: 'project Codex question hook', key: `${projectSource}:pre_tool_use:2:0`, sourcePath: projectSource, source: 'project', eventName: 'preToolUse',
        matcher: '^request_user_input$', timeoutSec: 86_400,
        command: 'node "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.codex/hooks/owner-menu.mjs"' },
    ];
    for (const hook of hooks) {
      if (typeof hook?.key !== 'string' || !hook.key || typeof hook.enabled !== 'boolean'
        || !['managed', 'trusted', 'untrusted', 'modified'].includes(hook.trustStatus)) throw new Error('hooks/list returned a malformed registration');
    }
    for (const { label, ...registration } of expected) {
      const matches = hooks.filter((hook) => hook.key === registration.key || (hook.eventName === registration.eventName
        && hook.sourcePath === registration.sourcePath && hook.matcher === registration.matcher));
      if (matches.length !== 1) throw new Error(`hooks/list reported ${matches.length} registrations for the ${label}`);
      const [hook] = matches;
      if (hook.handlerType !== 'command' || hook.async !== false
        || Object.entries(registration).some(([key, value]) => hook[key] !== value)) throw new Error(`the ${label} differs from the required registration`);
      if (!hook.enabled || hook.trustStatus !== 'trusted') throw new Error(`the ${label} is ${hook.enabled ? hook.trustStatus : 'disabled'}`);
    }
    const prompting = hooks.find((hook) => hook.enabled && ['untrusted', 'modified'].includes(hook.trustStatus));
    if (prompting) throw new Error(`enabled registration ${prompting.key} is ${prompting.trustStatus}`);
    if (identity instanceof Error) throw identity;
    requireVersionedCodex(identity.executable, (release) => execFileSync('mise', ['where', `codex@${release}`], {
      cwd: root, env: { ...process.env, MISE_OFFLINE: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024,
    }).trim());
    return { status: 'ready', ...identity };
  } catch (error) {
    throw new Error(`Codex native hook preflight failed. ${/** @type {Error} */ (error).message}. Inspect /hooks in Codex for the exact definitions.`);
  }
}

async function readCodexClaimHistory({ root, threadId }, { executable, verifyExecutable }) {
  const limit = 20;
  verifyExecutable();
  const { reply: { data, nextCursor }, identity } = await readNativeAppServer(root, 'thread/items/list', { threadId, limit }, executable);
  if (identity instanceof Error) throw identity;
  if (identity.executable !== executable) throw new Error('the claim history server differs from the checked native Codex executable');
  identity.verifyExecutable();
  verifyExecutable();
  if (!Array.isArray(data) || data.length > limit || nextCursor !== null) throw new Error('Codex claim history did not return one complete bounded page');
  return data;
}

async function observeCodexBinding({ root, address, wait }) {
  const path = codexBindingPath(root, address);
  const delivery = dirname(path);
  const folders = [dirname(delivery), delivery];
  const deadline = performance.now() + 5_000;
  for (;;) {
    if (lstatSync(path, { throwIfNoEntry: false })) return readCodexBinding({ root, address });
    // A missing record can still sit below an unsafe directory, which must fail before any wait.
    for (const folder of folders) {
      if (!lstatSync(folder, { throwIfNoEntry: false })) break;
      if (!isCanonicalLeadFolder(folder)) throw new Error(`${basename(folder)} must be an owned, physical 0700 directory`);
    }
    const remaining = deadline - performance.now();
    if (!wait || remaining <= 0) return null;
    await delay(Math.min(100, remaining));
  }
}

// The stdout lines of a streaming `hc` command run with `args`, read from its start; ending the iteration stops the command.
/** @param {string[]} args @param {(line: string) => void} print @returns {AsyncIterable<string>} */
function herdrLines(args, print) {
  const child = spawn('hc', args, { stdio: ['ignore', 'pipe', 'inherit'] });
  child.once('error', (error) => print(`hc ${args[0]} could not run: ${error.message}`));
  const reader = createInterface({ input: child.stdout });
  // The iterator is taken at once so the lines printed before the first read are kept.
  const lines = reader[Symbol.asyncIterator]();
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => lines.next(),
      return: async () => {
        child.kill();
        reader.close();
        return { done: true, value: undefined };
      },
    }),
  };
}

// The command, its operands and the enrolled project it names, or undefined for any other shape.
/** @returns {(NonNullable<ReturnType<typeof parseOperands>> & { project?: string }) | undefined} */
function parse(args) {
  const [command, ...words] = args;
  if (PROJECT_COMMANDS.includes(command) && words[0] === '--project') {
    const project = words[1];
    if (typeof project !== 'string' || project === '' || project.startsWith('-')) return undefined;
    const options = parseOperands(command, words.slice(2));
    return options && { ...options, project };
  }
  return parseOperands(command, words);
}

// The command and its operands, or undefined for any other shape.
/** @returns {{ command: 'start', card: number, login: string, runtimeOverride?: 'claude' | 'codex', choice?: { model: string, effort: string } } | { command: 'follow-main', localOid: string, fetchedOid: string } | { command: 'launch-job', words: string[] } | { command: 'wake' } | { command: 'bind-job' } | { command: 'forward' } | { command: 'forward-watch', coordinator: string, space: string } | { command: 'launch', runtime: string, login: string, model?: string, effort?: string } | { command: 'open', login?: string, runtimeOverride?: string } | { command: 'cards', login: string } | { command: 'unfinished', login: string } | undefined} */
function parseOperands(command, rest) {
  if (command === 'follow-main' && rest.length === 2 && rest.every((oid) => FULL_COMMIT.test(oid))) {
    return { command, localOid: rest[0], fetchedOid: rest[1] };
  }
  if (command === 'wake' && rest.length === 0) return { command };
  if (command === 'bind-job' && rest.length === 0) return { command };
  if (command === 'forward' && rest.length === 0) return { command };
  if (command === 'forward-watch' && rest.length === 4 && rest[0] === '--coordinator' && LOCAL_HERDR_TERMINAL.test(rest[1]) && rest[2] === '--space' && SPACE.test(rest[3])) {
    return { command, coordinator: rest[1], space: rest[3] };
  }
  if (command === 'launch-job' && rest.some((word) => !ENVIRONMENT_WORD.test(word))) return { command, words: rest };
  if (command === 'launch' && rest[0] === '--runtime' && rest[2] === '--login' && isGitHubLogin(rest[3])) {
    if (rest[1] === 'codex' && rest.length === 4) return { command, runtime: rest[1], login: rest[3] };
    if (rest[1] !== 'codex' && COORDINATOR_RUNTIMES.includes(rest[1]) && rest.length === 8 && rest[4] === '--model' && MODEL_NAME.test(rest[5]) && rest[6] === '--effort'
      && EFFORT_LEVELS.includes(rest[7])) {
      return { command, runtime: rest[1], login: rest[3], model: rest[5], effort: rest[7] };
    }
  }
  if (command === 'start' && CARD.test(rest[0]) && Number.isSafeInteger(Number(rest[0])) && rest[1] === '--login' && LOGIN.test(rest[2])) {
    const start = { command, card: Number(rest[0]), login: rest[2] };
    if (rest.length === 3) return start;
    const override = rest[3] === '--runtime' && RUNTIMES.includes(rest[4]) ? { runtimeOverride: rest[4] } : undefined;
    if (rest.length === 5 && override) return { ...start, ...override };
    const choiceAt = override ? 5 : 3;
    if (rest.length === choiceAt + 4 && rest[choiceAt] === '--model' && rest[choiceAt + 2] === '--effort') {
      return { ...start, ...override, choice: { model: rest[choiceAt + 1], effort: rest[choiceAt + 3] } };
    }
  }
  if ((command === 'open' || command === 'cards' || command === 'unfinished') && rest.length === 2 && rest[0] === '--login' && LOGIN.test(rest[1])) {
    return { command, login: rest[1] };
  }
  if (command === 'open' && rest.length === 4 && rest[0] === '--login' && LOGIN.test(rest[1]) && rest[2] === '--runtime' && COORDINATOR_RUNTIMES.includes(rest[3])) {
    return { command, login: rest[1], runtimeOverride: rest[3] };
  }
  if (command === 'open' && rest.length === 2 && rest[0] === '--runtime' && COORDINATOR_RUNTIMES.includes(rest[1])) {
    return { command, runtimeOverride: rest[1] };
  }
  return undefined;
}

async function main(args) {
  const options = parse(args);
  if (!options) {
    console.error(USAGE);
    return 2;
  }
  const print = (line) => console.log(line);
  let jobChoice;
  if (options.command === 'start' && options.choice) {
    try {
      jobChoice = readJobChoice(options.choice.model, options.choice.effort);
    } catch (error) {
      print(`Card ${options.card} not started: ${/** @type {Error} */ (error).message}`);
      return 2;
    }
  }
  try {
    if (options.command === 'bind-job') {
      if (process.platform !== 'linux') throw new Error('Codex Herdr binding requires Linux');
      const cwd = process.cwd();
      const root = realpathSync(repositoryRoot());
      if (cwd !== root) throw new Error('run bind-job from the canonical integration root');
      const binding = await readLiveCodexBinding({ root, hc: herdrCommand('hc', 5_000) });
      print(`Bound Codex Herdr job #${binding.card} at ${binding.terminalAddress} to thread ${binding.threadId}.`);
      return 0;
    }
    if (options.command === 'launch') return launchCoordinator({ ...options, env: process.env, spawn: spawnSync, print });
    if (options.command === 'launch-job') return launchJob({ command: options.words, env: process.env, spawn: spawnSync, print });
    if (options.command === 'forward-watch') return await forwardNotes({ hc: herdrCommand('hc'), events: (eventArgs) => herdrLines(eventArgs, print), coordinator: options.coordinator, space: options.space, print });
    const chooser = options.command === 'open' && options.login === undefined;
    const repository = repositoryRoot();
    const canonical = chooser || options.command === 'follow-main';
    const coordinatorRoot = canonical ? realpathSync(repository) : repository;
    // A home acts for its enrolled project on that project's clone and board, from the home's own Coordinator, so the project
    // comes from the list in the checkout that Coordinator is verified in. Its board is read only by the tracker tools.
    const project = options.project === undefined ? undefined
      : localHomeProject({ home: coordinatorRoot, name: options.project, git: defaultRunner(gitExecutable(), 'git.exe', { env: gitEnvironment() }) });
    const root = project === undefined ? coordinatorRoot : canonical ? realpathSync(project.root) : project.root;
    if (chooser && root !== realpathSync(process.cwd())) {
      throw new Error('open with the signed-in GitHub login from the repository root');
    }
    process.chdir(root);
    const herdrApp = herdrCommand('herdr-app');
    if (options.command === 'wake') return await wakeCoordinator({ root, herdrApp, hc: herdrCommand('hc'), print });
    if (options.command === 'forward') return await startForwarder({ root, coordinatorRoot, herdrApp, hc: herdrCommand('hc'), parent: process.env.HC_TERMINAL_ID, print });
    const git = (gitArgs) => execFileSync('git', gitArgs, { cwd: root,
      env: options.command === 'follow-main' ? { ...gitEnvironment(), GIT_NO_REPLACE_OBJECTS: '1' } : gitEnvironment(),
      encoding: 'utf8', stdio: 'pipe', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
    const state = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'fabraik-lead');
    // This command uses the shared fabraik-lead state folder only for the cap lock, so it makes the folder where the lock is taken.
    const lockCap = async (work) => {
      mkdirSync(state, { recursive: true, mode: 0o700 });
      return await capLock(state, work);
    };
    if (options.command === 'follow-main') {
      return await followMain({ ...options, root, coordinatorRoot, herdrApp, hc: herdrCommand('hc'), parent: process.env.HC_TERMINAL_ID,
        capLock: lockCap, git, print, ...(options.project === undefined && { enrolledProjects: () => coordinatedHomeProjects(coordinatorRoot) }) });
    }
    if (options.command === 'open') {
      if (chooser && configuredTracker() !== 'github') throw new Error('opening from the Herdr chooser requires a GitHub tracker');
      const login = options.login ?? readGitHubLogin(runGh);
      if (login === null) throw new Error('gh gave no GitHub login');
      return await openCoordinator({ root, login, runtimeOverride: options.runtimeOverride, git, herdrApp, hc: herdrCommand('hc'),
        capLock: lockCap, print });
    }
    const tracker = { rawGh: runGh, print, readBoard: project?.readBoard };
    if (options.command === 'cards') return await listCards(tracker);
    if (options.command === 'unfinished') return await listUnfinished({ root, herdrApp, hc: herdrCommand('hc'), git, hostname: hostname(), ...tracker });
    // What `{session}.jsonl` is in Claude's project folders: 'link' where any is a symbolic link, else 'file' where any is a
    // regular file, else undefined. startJob passes only a session it checked as a v4 UUID.
    const transcript = (session) => {
      const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
      let folders;
      try {
        folders = readdirSync(projects, { withFileTypes: true }).filter((entry) => entry.isDirectory());
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return undefined;
        throw error;
      }
      let kind;
      for (const folder of folders) {
        let found;
        try {
          found = lstatSync(join(projects, folder.name, `${session}.jsonl`));
        } catch (error) {
          if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') continue;
          throw error;
        }
        if (found.isSymbolicLink()) return 'link';
        if (found.isFile()) kind = 'file';
      }
      return kind;
    };
    return await startJob({ root, coordinatorRoot, card: options.card, login: options.login, runtimeOverride: options.runtimeOverride, jobChoice, herdrApp, hc: herdrCommand('hc'), parent: process.env.HC_TERMINAL_ID, hostname: hostname(), transcript, newSessionId: randomUUID,
      now: Date.now, cap: () => readCap(join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'fabraik', 'lead.json')),
      capLock: lockCap, git, checkCodexHooks, readCodexBinding: observeCodexBinding, readCodexClaimHistory, ...tracker });
  } catch (error) {
    const command = options.command === 'bind-job' ? 'Codex bind read-back' : 'Coordinator command';
    const reason = /** @type {Error} */ (error).message;
    print(options.command === 'follow-main' ? `Root update unavailable: ${reason.replace(/\s*[\r\n]+\s*/g, ' ').slice(0, 270)}`
      : `${command} stopped: ${reason}`);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
