// owner-menu.mjs: the owner-menu hooks' logic. Claude Code calls it on PermissionRequest and, for AskUserQuestion and
// ExitPlanMode, PostToolUse. Codex calls it on the exact request_user_input PreToolUse event. A Herdr job has FABRAIK_COORDINATED_JOB=1 with
// PRE_APPROVED_RUN_CARD and HC_TERMINAL_ID set. The sole local Claude Coordinator, marked FABRAIK_COORDINATED_COORDINATOR=1,
// can hand off only AskUserQuestion while the project's Herdr add-on is enabled.
//
// PermissionRequest records the ask as `ask.json` in its own folder `<Herdr home>/data/fabraik-asks/<terminal>/<askId>/` and
// waits for `answer.json`, which the queue panel or the coordinator writes there. A job ask records its main checkout
// as `repository`, or why it could not be read as `repositoryUnread`. A Coordinator ask records that checkout and the terminal's
// generation, which must still match when taking an answer and when ending the ask. A permission ask records `whole`, true only where its
// `input` is the uncut command of a Bash call or url of a WebFetch call and its one-line display is that text exactly, with
// no newline, tab or doubled space, and records a call whose uncut text holds a
// credential-looking token, cut or not, as words saying so instead. A valid answer for this ask becomes the decision Claude Code receives, after
// `taken.json` records the take; an invalid one, an allow of a permission call the panel did not show whole included, is set aside as `rejected.json`
// and the wait goes on. The wait ends with no decision, so the menu stays the tab's, when PostToolUse wrote `end.json`, a
// newer ask of the terminal supersedes it, the terminal is no longer blocked or the time is up. A question or plan hook never
// writes "delivered": only PostToolUse, which sees what Claude received, writes that end. A permission, which no PostToolUse
// follows, gets its delivered end from its own hook just before it prints its decision.
//
// PostToolUse ends the newest open ask whose questions or plan this call carries by writing its `end.json`. No answer it
// sees is recorded as approval: a Herdr job's merge waits only on its card's show-me-first marker. Codex records a panel answer as
// sent only when the hook writes the result to stdout.
//
// Seams: `env` (the marks and HERDR_APP_HOME), `git(args)` (git in the checkout, returning stdout), `hc(args)` and
// `herdrApp(args)` (resolving `{ code, stdout, stderr }`), `now()` (milliseconds) and `sleep(ms)`.

import { randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, normalize, parse, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { containedEntry } from './checkout-context.mjs';
import { REPLY_MAX, redact, savedIdentity } from './merge-evidence.mjs';
import { treeSettings } from './runtimes.mjs';

/** @typedef {import('./board-claim.mjs').HerdrCommand} HerdrCommand */

export const APPROVE_LABEL = 'Yes, deliver';

// The choices of a permission prompt and of a plan, approving choice first.
const PERMISSION_LABELS = ['Allow once', 'Deny'];
const PLAN_LABELS = ['Approve plan', 'Keep planning'];
const DENIED = 'The owner denied this from the queue panel.';
const KEEP_PLANNING = 'The owner asked to keep planning.';
// The queue panel's credential refusal, owner-queue.mjs's CREDENTIAL_REPLY, which it does not export.
const CREDENTIAL = 'it looks like it holds a credential';
const NOT_WHOLE = 'the panel did not show this call whole, so it cannot allow it';
const DELIVERED = { reason: 'delivered', via: 'panel' };
// The hook's own wait limit, the `timeout` .claude/settings.json gives it.
const WAIT_LIMIT_MS = 86_400_000;
// Leave time for bounded identity reads and a clean native fallback before Codex's command timeout.
const CODEX_WAIT_MS = WAIT_LIMIT_MS - 60_000;
const LOOK_MS = 1000;
const STATUS_MS = 5000;
const ASK_MAX = 1024 * 1024;
const ANSWER_MAX = 64 * 1024;
const TERMINAL_NAME = /^[A-Za-z0-9_-]+$/;
const CARD_NUMBER = /^[1-9]\d*$/;
const ASK_ID = /^[a-f0-9]{32}$/;
const CODEX_QUESTION = 'request_user_input';

/** @typedef {{ role: 'job' | 'coordinator', repository: string, terminal: string, terminalPid: number,
 *   terminalCreatedMs: number, card?: string, worktree?: string }} CodexQuestionIdentity */

// Claude Code returns a hook decision. Codex writes it through the supplied seam before recording the handoff.
/**
 * @param {any} input any because it is the hook's parsed JSON, checked below
 * @param {{ env: NodeJS.ProcessEnv, git: (args: string[]) => string, hc: HerdrCommand, herdrApp?: HerdrCommand,
 *   now: () => number, sleep: (ms: number) => Promise<unknown>, codexEntryTime?: number,
 *   identifyCodex?: (input: unknown, scope: { root: string, terminal: string }) => Promise<CodexQuestionIdentity | undefined>,
 *   wakeJobQuestion?: (root: string, signal: AbortSignal) => Promise<unknown>,
 *   writeCodexDecision?: (output: unknown) => Promise<unknown> }} seams
 * @returns {Promise<any>} any because it is the hook decision JSON written back
 */
export async function ownerMenu(input, { env, git, hc, herdrApp, now, sleep, codexEntryTime, identifyCodex, wakeJobQuestion, writeCodexDecision }) {
  const terminal = env.HC_TERMINAL_ID;
  if (terminal === undefined || !TERMINAL_NAME.test(terminal)) return undefined;
  if (!input || typeof input !== 'object' || typeof input.cwd !== 'string' || !input.tool_input || typeof input.tool_input !== 'object') return undefined;
  const { hook_event_name: event, tool_name: toolName } = input;
  const store = terminalStore(env, terminal, toolName === CODEX_QUESTION);
  if (store === undefined) return undefined;
  const context = { terminal, store, git, hc, now, sleep };
  if (toolName === CODEX_QUESTION) {
    return awaitCodexAnswer(input, { ...context, env, codexEntryTime, identifyCodex, wakeJobQuestion, writeCodexDecision });
  }
  // A pinned job keeps its existing route even if the Coordinator mark is also present.
  if (env.FABRAIK_COORDINATED_JOB === '1') {
    const card = env.PRE_APPROVED_RUN_CARD;
    if (!CARD_NUMBER.test(card ?? '')) return undefined;
    if (event === 'PermissionRequest') return awaitAnswer(input, { ...context, card });
    if (event === 'PostToolUse' && ['AskUserQuestion', 'ExitPlanMode'].includes(toolName)) return endAsk(input, context);
    return undefined;
  }
  // Only a native question can be answered for the Coordinator. Permission and plan decisions stay in its tab.
  if (env.FABRAIK_COORDINATED_COORDINATOR !== '1' || toolName !== 'AskUserQuestion' || !['PermissionRequest', 'PostToolUse'].includes(event)) return undefined;
  const questions = coordinatorQuestions(input.tool_input.questions);
  if (!questions) return undefined;
  const coordinator = await coordinatorIdentity({ terminal, git, hc, herdrApp });
  if (!coordinator) return undefined;
  const questionContext = { ...context, coordinator, questions };
  return event === 'PermissionRequest' ? awaitAnswer(input, questionContext) : endAsk(input, questionContext);
}

async function coordinatorIdentity({ terminal, git, hc, herdrApp }) {
  try {
    const repository = enabledHerdrRoot(git);
    if (!repository) return undefined;
    // Herdr-off installs omit the roster module.
    const { coordinatorTerminals } = await import('./coordinator.mjs');
    const { terminals } = await coordinatorTerminals({ root: repository, herdrApp, hc });
    const running = terminals.filter((entry) => entry.running);
    const [coordinator] = running;
    if (running.length !== 1 || coordinator.address !== terminal || (coordinator.runtime ?? coordinator.foregroundName) !== 'claude') return undefined;
    const { pid: terminalPid, createdMs: terminalCreatedMs } = coordinator;
    if (!Number.isSafeInteger(terminalPid) || terminalPid <= 0 || !Number.isSafeInteger(terminalCreatedMs) || terminalCreatedMs <= 0) return undefined;
    return { role: 'coordinator', repository, terminalPid, terminalCreatedMs };
  } catch {
    return undefined;
  }
}

function enabledHerdrRoot(git) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  if (!isAbsolute(common)) return undefined;
  const root = normalize(dirname(common));
  return treeSettings(root).herdr ? root : undefined;
}

// --- The ask -------------------------------------------------------------------------------------------------------

const kindOf = (toolName) => (toolName === 'AskUserQuestion' ? 'question' : toolName === 'ExitPlanMode' ? 'plan' : 'permission');

// Whether `questions` is AskUserQuestion's list: each with question text, a header, a multiSelect flag and labelled options.
const wellFormed = (questions) => Array.isArray(questions) && questions.length > 0 && questions.every((q) => q && typeof q.question === 'string'
  && typeof q.header === 'string' && typeof q.multiSelect === 'boolean' && Array.isArray(q.options) && q.options.length > 0
  && q.options.every((option) => option && typeof option.label === 'string'))
  && new Set(questions.map((q) => q.question)).size === questions.length;

// Keep credential-looking text in the native question, outside the queue's durable store.
function coordinatorQuestions(questions) {
  if (!wellFormed(questions)) return undefined;
  const visible = questions.map(({ question, header, multiSelect, options }) => ({
    question, header, multiSelect,
    options: options.map(({ label, description }) => ({ label, ...(typeof description === 'string' && { description }) })),
  }));
  return visible.some(credentialQuestion) ? undefined : visible;
}

function credentialQuestion({ id, question, header, options }) {
  return [id ?? '', question, header, ...options.flatMap(({ label, description }) => [label, description ?? ''])]
    .some((value) => redact(value) !== value);
}

const nonempty = (value) => typeof value === 'string' && value.trim() !== '';
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const distinct = (values) => new Set(values).size === values.length;

function codexQuestions(questions) {
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 3 || !questions.every((q) => isRecord(q)
      && nonempty(q.id) && nonempty(q.question) && nonempty(q.header) && !q.isSecret && !q.is_secret
      && Array.isArray(q.options) && q.options.length > 0 && q.options.every((option) => isRecord(option)
        && nonempty(option.label) && typeof option.description === 'string')
      && distinct(q.options.map(({ label }) => label)) && !credentialQuestion(q))
      || !distinct(questions.map(({ id }) => id))) return undefined;
  return questions.map(({ id, question, header, options }) => ({
    id, question, header, multiSelect: false, options: options.map(({ label, description }) => ({ label, description })),
  }));
}

// The deliver question of `questions`: undefined where none offers APPROVE_LABEL (an ordinary menu), `{ question }` for the one
// single-choice question that does with no repeated choice, or `{ cause }` saying why the menu is no deliver question whose
// version the hook can capture.
function deliverQuestion(questions) {
  const offering = questions.filter((q) => q.options.some((option) => option.label === APPROVE_LABEL));
  if (offering.length === 0) return undefined;
  if (offering.length === 1 && !offering[0].multiSelect) {
    const labels = offering[0].options.map((option) => option.label);
    if (new Set(labels).size < labels.length) return { cause: 'the deliver question must not repeat a choice' };
    return { question: offering[0] };
  }
  return { cause: `the menu must hold exactly one single-choice question offering "${APPROVE_LABEL}"` };
}

// The version the job shows the owner now: its HEAD and the identity of its saved card there.
function currentVersion({ card, git }, cwd) {
  const head = git(['rev-parse', '--verify', 'HEAD']).trim();
  return { head, identity: savedIdentity(card, cwd, head, git) };
}

// The job's main checkout, the parent folder of its common git folder, or why it could not be read.
function repositoryOf(git) {
  try {
    return { repository: dirname(git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()) };
  } catch (error) {
    return { repositoryUnread: /** @type {Error} */ (error).message.slice(0, REPLY_MAX) };
  }
}

// What an ask records of the tool call `toolName` made with `toolInput`, by kind.
function askContent(kind, toolName, toolInput) {
  if (kind === 'question') return { questions: toolInput.questions };
  if (kind === 'plan') return { plan: toolInput.plan };
  const shown = toolName === 'Bash' ? toolInput.command : toolName === 'WebFetch' ? toolInput.url : undefined;
  const summary = String(toolInput.command ?? toolInput.file_path ?? toolInput.url ?? JSON.stringify(toolInput));
  const input = summary.slice(0, REPLY_MAX);
  if (redact(summary) !== summary || redact(input) !== input) return { input: `Not shown here: ${CREDENTIAL}`, whole: false };
  return { input, whole: typeof shown === 'string' && shown === input && input === input.replace(/\s+/g, ' ').trim() };
}

async function awaitAnswer(input, context) {
  const { terminal, store, now, sleep, coordinator } = context;
  const kind = kindOf(input.tool_name);
  const toolInput = input.tool_input;
  if (kind === 'question' && !wellFormed(toolInput.questions)) return undefined;
  if (kind === 'plan' && typeof toolInput.plan !== 'string') return undefined;
  let version;
  const deliver = !coordinator && kind === 'question' ? deliverQuestion(toolInput.questions) : undefined;
  if (deliver?.cause) version = { versionUnread: deliver.cause };
  else if (deliver) {
    try {
      version = { version: currentVersion(context, input.cwd) };
    } catch (error) {
      version = { versionUnread: /** @type {Error} */ (error).message.slice(0, REPLY_MAX) };
    }
  }
  const id = randomBytes(16).toString('hex');
  const folder = join(store, id);
  mkdirSync(folder, { recursive: true });
  const askedAt = now();
  const content = coordinator ? { worktree: coordinator.repository, questions: context.questions, ...coordinator }
    : { worktree: input.cwd, card: context.card, ...askContent(kind, input.tool_name, toolInput), ...version, ...repositoryOf(context.git) };
  const ask = { format: 1, id, terminal, pid: process.pid, kind, toolName: input.tool_name, ...content, askedAt };
  writeAtomic(join(folder, 'ask.json'), `${JSON.stringify(ask)}\n`);

  const started = now();
  let statusAt = started;
  for (;;) {
    await sleep(LOOK_MS);
    if (existsSync(join(folder, 'end.json')) || supersededBy(store, id, askedAt)) return undefined;
    if (now() - statusAt >= STATUS_MS) {
      statusAt = now();
      if (!(await blocked(context))) return undefined;
    }
    if (now() - started >= WAIT_LIMIT_MS) return undefined;
    const answerFile = join(folder, 'answer.json');
    if (!existsSync(answerFile)) continue;
    if (coordinator && !(await blocked(context))) return undefined;
    let decision;
    try {
      decision = decide(ask, toolInput, readCapped(answerFile, ANSWER_MAX));
    } catch (error) {
      writeAtomic(join(folder, 'rejected.json'), `${JSON.stringify({ format: 1, reason: /** @type {Error} */ (error).message })}\n`);
      unlinkSync(answerFile);
      continue;
    }
    writeAtomic(join(folder, 'taken.json'), `${JSON.stringify({ takenAt: now() })}\n`);
    if (kind === 'permission') writeAtomic(join(folder, 'end.json'), `${JSON.stringify(DELIVERED)}\n`);
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
  }
}

// Whether another ask of the terminal was asked after this one; an unreadable one supersedes nothing.
const supersededBy = (store, id, askedAt) => readdirSync(store).some((other) => other !== id && (readAsk(store, other)?.askedAt ?? -Infinity) > askedAt);

async function awaitCodexAnswer(input, context) {
  const { env, git, terminal, store, now, sleep, codexEntryTime, identifyCodex, wakeJobQuestion, writeCodexDecision } = context;
  const deadline = (codexEntryTime ?? now()) + CODEX_WAIT_MS;
  const job = env.FABRAIK_COORDINATED_JOB === '1';
  const card = env.PRE_APPROVED_RUN_CARD;
  if ((job ? !CARD_NUMBER.test(card ?? '') : env.FABRAIK_COORDINATED_COORDINATOR !== '1')
      || input.hook_event_name !== 'PreToolUse' || !nonempty(input.turn_id) || !nonempty(input.tool_use_id)
      || Object.hasOwn(input, 'agent_id') || Object.hasOwn(input, 'agent_type') || !identifyCodex || !writeCodexDecision) return;
  const questions = codexQuestions(input.tool_input.questions);
  if (!questions) return;
  let root;
  try {
    root = enabledHerdrRoot(git);
  } catch {
    return;
  }
  if (!root) return;
  const identify = () => identifyCodex(input, { root, terminal });
  const identity = await identify();
  if (!identity || identity.role !== (job ? 'job' : 'coordinator') || identity.repository !== root || identity.terminal !== terminal
      || !positiveInteger(identity.terminalPid) || !positiveInteger(identity.terminalCreatedMs)
      || (job && (identity.card !== card || !identity.worktree))) return;
  const askedAt = now();
  if (askedAt >= deadline) return;
  const id = randomBytes(16).toString('hex');
  const folder = join(store, id);
  const ask = { format: 1, id, pid: process.pid, kind: 'question', toolName: CODEX_QUESTION,
    ...identity, worktree: identity.worktree ?? root, questions, askedAt, deadline };
  const contents = JSON.stringify(ask) + '\n';
  if (Buffer.byteLength(contents) > ASK_MAX) return;
  const askFile = join(folder, 'ask.json');
  codexEntry(askFile);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  codexEntry(askFile);
  writeAtomic(askFile, contents);

  const wake = new AbortController();
  const notifying = job && wakeJobQuestion?.(root, wake.signal).catch(() => {});
  try {
    await waitForCodexAnswer({ ask, store, folder, identify, identity, now, sleep, writeCodexDecision, wake });
  } finally {
    wake.abort();
    await (notifying || undefined);
  }
}

async function waitForCodexAnswer({ ask, store, folder, identify, identity, now, sleep, writeCodexDecision, wake }) {
  const answerFile = join(folder, 'answer.json');
  const endFile = join(folder, 'end.json');
  const current = () => now() < ask.deadline && !codexEntry(endFile).entry && isDeepStrictEqual(newestCodexAsk(store), ask);
  let statusAt = ask.askedAt;
  for (;;) {
    await sleep(LOOK_MS);
    if (!current()) return;
    // The queue links its staged answer into place before removing the staging name.
    const hasAnswer = codexEntry(answerFile, { allowHardlink: true }).entry?.nlink === 1;
    if (hasAnswer || now() - statusAt >= STATUS_MS) {
      statusAt = now();
      if (!isDeepStrictEqual(await identify(), identity) || !current()) return;
    }
    if (!hasAnswer) continue;
    let answers;
    let via;
    try {
      const record = answerRecord(ask, readCodexFile(answerFile, ANSWER_MAX));
      onlyKeys(record, ['format', 'askId', 'by', 'answers'], 'the answer');
      answers = Object.fromEntries(Object.entries(questionAnswers(ask.questions, record, 'id'))
        .map(([id, answer]) => [id, { answers: [answer] }]));
      via = record.by;
    } catch {
      if (codexEntry(answerFile, { allowHardlink: true }).entry?.nlink !== 1) continue;
      const rejected = join(folder, 'rejected.json');
      codexEntry(rejected);
      writeAtomic(rejected, JSON.stringify({ format: 1, reason: 'invalid Codex question answer' }) + '\n');
      unlinkSync(answerFile);
      continue;
    }
    if (now() >= ask.deadline) return;
    wake.abort();
    const taken = join(folder, 'taken.json');
    if (codexEntry(taken).entry) return;
    writeAtomic(taken, JSON.stringify({ takenAt: now() }) + '\n');
    const prefix = via === 'panel' ? 'Owner answered in Fabraik Queue:' : 'Coordinator relayed an answer in Fabraik Queue:';
    await writeCodexDecision({ hookSpecificOutput: {
      hookEventName: 'PreToolUse', permissionDecision: 'deny',
      permissionDecisionReason: `${prefix} ${JSON.stringify({ answers })}`,
    } });
    codexEntry(endFile);
    writeAtomic(endFile, JSON.stringify({ reason: 'sent-to-codex', via }) + '\n');
    return;
  }
}

// The machine-wide cap discounts only the newest pending question of this exact live job.
export function activeCodexJobQuestion({ root, address, card, pid, created, now }) {
  const store = terminalStore(process.env, address, true);
  if (store === undefined) return false;
  try {
    const ask = newestCodexAsk(store);
    const at = now();
    if (ask?.kind !== 'question' || ask.toolName !== CODEX_QUESTION || ask.role !== 'job'
        || ask.terminal !== address || ask.repository !== root || ask.card !== card || typeof ask.worktree !== 'string'
        || !isAbsolute(ask.worktree) || ask.worktree === root
        || !positiveInteger(pid) || ask.terminalPid !== pid || !positiveInteger(created) || ask.terminalCreatedMs !== created
        || !positiveInteger(ask.pid) || !positiveInteger(ask.askedAt) || !positiveInteger(ask.deadline)
        || ask.askedAt > at || ask.deadline <= at || ask.deadline - ask.askedAt > CODEX_WAIT_MS
        || !codexQuestions(ask.questions)) return false;
    process.kill(ask.pid, 0);
    return ['answer.json', 'taken.json', 'end.json'].every((name) => !codexEntry(join(store, ask.id, name)).entry);
  } catch {
    return false;
  }
}

function newestCodexAsk(store) {
  codexEntry(join(store, 'ask.json'));
  const asks = readdirSync(store).filter((id) => ASK_ID.test(id)).map((id) => readAsk(store, id, readCodexFile))
    .filter(Boolean).sort((a, b) => b.askedAt - a.askedAt);
  return asks[0]?.askedAt === asks[1]?.askedAt ? undefined : asks[0];
}

// Whether Herdr shows the terminal blocked on the owner; an unreadable status counts as not blocked, which ends the wait.
async function blocked({ hc, terminal, coordinator }) {
  const reply = await hc(['get', terminal, '--json']);
  try {
    if (reply.code !== 0) return false;
    const record = JSON.parse(reply.stdout);
    return record.status?.state === 'blocked' && (!coordinator || (record.state === 'live' && record.address === terminal
      && record.pid === coordinator.terminalPid && record.created_ms === coordinator.terminalCreatedMs));
  } catch {
    return false;
  }
}

// --- Answers -------------------------------------------------------------------------------------------------------

// The owner's words as one line, refused as the queue panel refuses a reply.
function replyWords(text) {
  const words = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (words === '' || [...words].length > REPLY_MAX) throw new Error(`an answer's text needs 1 to ${REPLY_MAX} characters`);
  if (redact(words) !== words) throw new Error(CREDENTIAL);
  return words;
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function onlyKeys(record, allowed, what) {
  const extra = Object.keys(record).filter((key) => !allowed.includes(key));
  if (extra.length > 0) throw new Error(`${what} holds keys it may not: ${extra.join(', ')}`.slice(0, REPLY_MAX));
}

// The value Claude receives for question `q` from its answer entry: the chosen labels in option order, then the text.
function joinedAnswer(q, entry) {
  if (!isRecord(entry)) throw new Error(`the answer to "${q.header}" is not a record`);
  onlyKeys(entry, ['choices', 'text'], `the answer to "${q.header}"`);
  const labels = q.options.map((option) => option.label);
  const choices = entry.choices ?? [];
  if (!Array.isArray(choices) || ('choices' in entry && choices.length === 0)) throw new Error(`the choices for "${q.header}" are not a list of labels`);
  if (choices.some((choice) => !labels.includes(choice)) || new Set(choices).size !== choices.length) {
    throw new Error(`the choices for "${q.header}" are not distinct labels it offers`);
  }
  const text = 'text' in entry ? [replyWords(entry.text)] : [];
  if (choices.length + text.length === 0) throw new Error(`"${q.header}" has no choice and no text`);
  if (!q.multiSelect && choices.length + text.length !== 1) throw new Error(`"${q.header}" takes one choice or a text`);
  return [...labels.filter((label) => choices.includes(label)), ...text].join(', ');
}

// The answers Claude receives for a question ask from answer record `record`, keyed by question text.
function questionAnswers(questions, record, key = 'question') {
  if (!isRecord(record.answers)) throw new Error('the answer holds no answers record');
  const keys = questions.map((q) => q[key]);
  onlyKeys(record.answers, keys, 'the answers record');
  const missing = keys.filter((value) => !Object.hasOwn(record.answers, value));
  if (missing.length > 0) throw new Error(`the answers record misses ${missing.length} question(s)`);
  return Object.fromEntries(questions.map((q) => [q[key], joinedAnswer(q, record.answers[q[key]])]));
}

function answerRecord(ask, text) {
  const record = JSON.parse(text);
  if (!isRecord(record) || record.format !== 1) throw new Error('the answer is not a format 1 record');
  if (record.askId !== ask.id) throw new Error('the answer names another ask');
  if (record.by !== 'panel' && record.by !== 'coordinator') throw new Error('the answer names no panel or coordinator');
  return record;
}

// The decision answer text `text` gives ask `ask`, whose tool call carried `toolInput`, or throws why it is refused.
function decide(ask, toolInput, text) {
  const record = answerRecord(ask, text);
  if (ask.kind === 'question') {
    onlyKeys(record, ['format', 'askId', 'by', 'answers'], 'the answer');
    return { behavior: 'allow', updatedInput: { questions: toolInput.questions, answers: questionAnswers(toolInput.questions, record) } };
  }
  onlyKeys(record, ['format', 'askId', 'by', 'choice', 'text'], 'the answer');
  if (('choice' in record) === ('text' in record)) throw new Error('the answer needs exactly one of a choice and a text');
  const [approve, decline] = ask.kind === 'plan' ? PLAN_LABELS : PERMISSION_LABELS;
  if ('text' in record) return { behavior: 'deny', message: replyWords(record.text) };
  if (record.choice === approve) {
    if (ask.kind === 'plan') return { behavior: 'allow', updatedInput: toolInput };
    if (ask.whole !== true) throw new Error(NOT_WHOLE);
    return { behavior: 'allow' };
  }
  if (record.choice === decline) return { behavior: 'deny', message: ask.kind === 'plan' ? KEEP_PLANNING : DENIED };
  throw new Error('the answer\'s choice is not one this menu offers');
}

// --- After the tool ------------------------------------------------------------------------------------------------

async function endAsk(input, context) {
  const { store, coordinator, terminal } = context;
  const toolInput = input.tool_input;
  const { answers, ...asked } = toolInput;
  const matchesSubject = (ask) => (coordinator ? ask.role === coordinator.role && ask.repository === coordinator.repository
    && ask.terminal === terminal && ask.terminalPid === coordinator.terminalPid && ask.terminalCreatedMs === coordinator.terminalCreatedMs
    : ask.role !== 'coordinator');
  const matches = (ask) => matchesSubject(ask) && (input.tool_name === 'AskUserQuestion'
    ? ask.kind === 'question' && ask.toolName !== CODEX_QUESTION && isDeepStrictEqual(ask.questions, coordinator ? context.questions : asked.questions)
    : ask.kind === 'plan' && ask.plan === asked.plan);
  const open = (existsSync(store) ? readdirSync(store) : [])
    .filter((id) => !existsSync(join(store, id, 'end.json')))
    .map((id) => readAsk(store, id))
    .filter((ask) => ask && matches(ask))
    .sort((a, b) => b.askedAt - a.askedAt);
  const ask = open[0];
  if (ask) {
    const folder = join(store, ask.id);
    const reason = coordinator ? "answered in the Coordinator's tab" : "answered in the job's tab";
    writeAtomic(join(folder, 'end.json'), `${JSON.stringify(sentByPanel(ask, folder, toolInput, answers) ? DELIVERED : { reason })}\n`);
  }
}

// Whether the answer Claude received is the one this ask's hook took from the panel or the coordinator.
function sentByPanel(ask, folder, toolInput, answers) {
  if (!existsSync(join(folder, 'taken.json'))) return false;
  try {
    const sent = decide(ask, toolInput, readCapped(join(folder, 'answer.json'), ANSWER_MAX));
    return ask.kind === 'plan' ? sent.behavior === 'allow' : isDeepStrictEqual(sent.updatedInput?.answers, answers);
  } catch {
    return false;
  }
}

// --- Files ---------------------------------------------------------------------------------------------------------

// The ask record in folder `id` of `store`, or undefined where it is missing, oversized or not an ask.
function readAsk(store, id, read = readCapped) {
  try {
    const ask = JSON.parse(read(join(store, id, 'ask.json'), ASK_MAX));
    return isRecord(ask) && ask.format === 1 && ask.id === id && Number.isFinite(ask.askedAt) ? ask : undefined;
  } catch {
    return undefined;
  }
}

function terminalStore(env, terminal, codex = false) {
  let home = resolve(env.HERDR_APP_HOME || join(homedir(), '.config', 'herdr-app'));
  if (codex) {
    try {
      home = realpathSync(home);
    } catch (error) {
      // A missing home can be created after the usual physical path checks.
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') return undefined;
    }
  }
  return join(home, 'data', 'fabraik-asks', terminal);
}

function codexEntry(path, { allowHardlink = false } = {}) {
  const { root } = parse(path);
  const entry = containedEntry(root, path.slice(root.length).split(sep));
  if (!allowHardlink && entry.entry && entry.entry.nlink !== 1) throw new Error('the Codex question entry has another link');
  return entry;
}

function readCodexFile(path, max) {
  const { entry } = codexEntry(path);
  if (!entry || entry.size > max) throw new Error('the Codex question entry is missing or oversized');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== entry.dev || opened.ino !== entry.ino) throw new Error('the Codex question entry changed');
    const bytes = Buffer.alloc(entry.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) return bytes.toString('utf8', 0, length);
      length += count;
    }
    throw new Error('the Codex question entry is oversized');
  } finally {
    closeSync(fd);
  }
}

function readCapped(path, max) {
  if (statSync(path).size > max) throw new Error(`${path} is over ${max} bytes`);
  return readFileSync(path, 'utf8');
}

// Writes `text` to `path` through a rename, so no reader sees part of it.
function writeAtomic(path, text) {
  const staged = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(staged, text);
  renameSync(staged, path);
}
