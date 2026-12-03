import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { installFakeGh } from './fake-gh.mjs';
import { GITHUB_TEST_CONFIG, copyToolkit } from './board-toolkit-copy.mjs';

// The command runs from a toolkit copy wired to the literal test configuration, so no case
// depends on the board this install's own board-config.mjs names.
const toolkit = copyToolkit(GITHUB_TEST_CONFIG);
after(() => toolkit.cleanup());
// A namespace, so the file loads while a test reads an export the module may lack.
const claimModule = await toolkit.load('lib/board-claim.mjs');
const { BOARD_CLAIM_HELP, RUNTIMES, main } = claimModule;
const { BOARD_OWNER, BOARD_OWNER_TYPE, BOARD_PROJECT_NUMBER, BOARD_REPOSITORY } = await toolkit.load('lib/board-config.mjs');
const { claimLines } = await toolkit.load('lib/board.mjs');

const SCRIPT = toolkit.script('board-claim.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'board-claim-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function outputSink() {
  const sink = { stdout: '', stderr: '' };
  sink.log = (line) => { sink.stdout += `${line}\n`; };
  sink.error = (line) => { sink.stderr += `${line}\n`; };
  return sink;
}

// Every `gh` call is recorded and fails, so a call that should not happen is both counted and
// unable to make a card look free.
function recordingExec() {
  const calls = [];
  return { calls, exec: (args) => { calls.push(args); throw new Error('unexpected gh call'); } };
}

const GOOD = ['616', '--intake', 'intake.txt', '--runtime', 'Codex'];
const GOOD_CHECK = ['616', '--intake', 'intake.txt', '--check'];

function run(args, deps = {}) {
  const sink = outputSink();
  const { exec, calls } = recordingExec();
  const status = main(args, { ghExec: exec, output: sink, tracker: 'github', hostname: 'runner-1.local', ...deps });
  return { status, calls, stdout: sink.stdout, stderr: sink.stderr };
}

const REFUSED_ARGS = {
  'no arguments': [],
  'a card number of zero': ['0', '--intake', 'intake.txt', '--check'],
  'a negative card number': ['-3', '--intake', 'intake.txt', '--check'],
  'a card number with trailing text': ['12x', '--intake', 'intake.txt', '--check'],
  'a decimal card number': ['1.5', '--intake', 'intake.txt', '--check'],
  'a zero-led card number': ['007', '--intake', 'intake.txt', '--check'],
  'a card number beyond the safe integers': ['99999999999999999999', '--intake', 'intake.txt', '--check'],
  'a missing --intake': ['616', '--check'],
  'an --intake with no value': ['616', '--check', '--intake'],
  'an --intake whose value is a flag': ['616', '--intake', '--check'],
  'neither --runtime nor --check': ['616', '--intake', 'intake.txt'],
  'both --runtime and --check': ['616', '--intake', 'intake.txt', '--runtime', 'Codex', '--check'],
  'a --runtime with no value': ['616', '--intake', 'intake.txt', '--runtime'],
  'an unknown flag': ['616', '--intake', 'intake.txt', '--check', '--force'],
  'a repeated --intake': ['616', '--intake', 'a.txt', '--intake', 'b.txt', '--check'],
  'a repeated --check': ['616', '--intake', 'intake.txt', '--check', '--check'],
  'a stray extra argument': ['616', 'extra', '--intake', 'intake.txt', '--check'],
  '--help with another argument': ['--help', '616'],
};

for (const [name, args] of Object.entries(REFUSED_ARGS)) {
  test(`board-claim refuses ${name} with exit 1 and no gh call`, () => {
    const { status, calls, stdout, stderr } = run(args);
    assert.equal(status, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /^board-claim: /);
    assert.deepEqual(calls, []);
  });
}

for (const runtime of ['Codex ', 'codex', 'Claude', 'Claude Code ', 'Claude Code Cloud', '']) {
  test(`board-claim refuses --runtime ${JSON.stringify(runtime)} with exit 1 and no gh call`, () => {
    const { status, calls, stderr } = run(['616', '--intake', 'intake.txt', '--runtime', runtime]);
    assert.equal(status, 1);
    assert.match(stderr, /--runtime must be exactly one of "Claude Code", "Codex", "Claude Code cloud"/);
    assert.deepEqual(calls, []);
  });
}

for (const hostname of ['', '-host', '.host', 'host name', 'host;touch x', 'a_b', 'host\n', 'höst']) {
  test(`board-claim refuses the hostname ${JSON.stringify(hostname)} in claim mode with exit 1 and no gh call`, () => {
    const { status, calls, stderr } = run(GOOD, { hostname });
    assert.equal(status, 1);
    assert.match(stderr, /cannot go into a claim comment/);
    assert.deepEqual(calls, []);
  });
}

for (const tracker of ['markdown', 'linear', 'jira', 'azure']) {
  test(`board-claim refuses the ${tracker} tracker with exit 1, naming claim-reads.md, and no gh call`, () => {
    for (const args of [GOOD, GOOD_CHECK]) {
      const { status, calls, stderr } = run(args, { tracker });
      assert.equal(status, 1);
      assert.match(stderr, new RegExp(`"${tracker}".*references/claim-reads\\.md`));
      assert.deepEqual(calls, []);
    }
  });
}

test('board-claim --help prints the modes and exits 0 with no gh call', () => {
  const { status, calls, stdout, stderr } = run(['--help']);
  assert.equal(status, 0);
  assert.equal(stdout, `${BOARD_CLAIM_HELP}\n`);
  assert.equal(stderr, '');
  assert.deepEqual(calls, []);
});

// The free check. Each case is a card picked from an intake document, in the form `board.mjs
// --intake` prints it, judged against the two live reads the resume skill's "3. Start the job"
// names: the card read's `--json state,assignees,comments` reply and the board read's GraphQL
// `projectItems` reply, each as gh returns it.

const ISSUE = 616;
const BOARD_LINE = `Board ${BOARD_OWNER}/${BOARD_REPOSITORY} project ${BOARD_PROJECT_NUMBER} — Backlog/Ready: 2 of 2 item(s)`;
const CLAIM = 'Claim: omarchy, Claude Code, 2026-11-10T21:10Z';

// A claim whose first line is longer than the 1,000 characters one intake line carries. By hand:
// the first 1,000 hold the 47-character prefix and 953 x's, so the cut falls after the prefix's
// last space, and the remaining 995 characters fit on one `|+ ` line.
const LONG_PREFIX = 'Claim: omarchy, Claude Code, 2026-11-10T21:10Z ';
const LONG_CLAIM = `${LONG_PREFIX}${'x'.repeat(990)} tail`;
const LONG_CLAIM_LINES = [`| ${LONG_PREFIX}`, `|+ ${'x'.repeat(990)} tail`];

// The card's summary section, as the intake prints it.
function cardSection({ column = 'Ready', assignees = 'none', claim = ['claim: none in 0 comment(s)'] } = {}) {
  return [
    `=== #${ISSUE} [${column}] One claim command ===`,
    'Workstream: Product',
    'parent: none',
    'open blockers: none',
    `assignees: ${assignees}`,
    'proposal: no',
    ...claim,
    'owner questions: 0',
    'what to build: 1 line(s)',
    '| One command claims a picked card.',
    `card text: /tmp/board-intake/${ISSUE}.txt, 30 line(s)`,
  ];
}

// Another card's section first, carrying a claim of its own, so the card's section is found by
// its own heading and not by being the first.
const OTHER_SECTION = [
  '=== #617 [Backlog] Another card ===',
  'Workstream: Product',
  'parent: none',
  'open blockers: none',
  'assignees: @elsewhere',
  'proposal: no',
  'claim: comment 1 of 1',
  '| Claim: elsewhere, Codex, 2026-11-09T10:00Z',
  'owner questions: 0',
  'what to build: 1 line(s)',
  '| Another outcome.',
  'card text: /tmp/board-intake/617.txt, 20 line(s)',
];

// The intake document: the listing, then the card summaries, then the end line counting every
// line including itself. `endShift` miscounts that end line, and `endLine: false` leaves it out, as a
// truncated capture would.
/** @param {{ board?: string, section?: string[] | null, endShift?: number, endLine?: boolean }} [options] */
function intakeFile({ board = BOARD_LINE, section = cardSection(), endShift = 0, endLine = true } = {}) {
  const lines = [
    board,
    '',
    '── Product (2) ──',
    `#${ISSUE} [Ready] One claim command`,
    '    task',
    '#617 [Backlog] Another card',
    '    task',
    '',
    'Card summaries: 2 pickable card(s), then 0 claimed card(s) with no closing pull request.',
    'Lines starting "| " are card text, and "|+ " continues the line above it. Each card\'s full body and comments are in the file its "card text:" line names.',
    '',
    ...OTHER_SECTION,
    ...(section === null ? [] : ['', ...section]),
    '',
  ];
  const all = endLine ? [...lines, `board intake: end of document, ${lines.length + 1 + endShift} line(s).`] : lines;
  const path = join(mkdtempSync(join(scratch, 'intake-')), 'board-intake.txt');
  writeFileSync(path, `${all.join('\n')}\n`);
  return path;
}

// A comment as the card read returns it: a body alone, or a comment whose fields replace the defaults.
const commentOf = (comment, index) => ({
  id: `IC_kwDOcomment${index + 1}`,
  author: { login: 'carol' },
  authorAssociation: 'OWNER',
  createdAt: `2026-11-10T21:${String(10 + index).padStart(2, '0')}:00Z`,
  url: `https://github.com/${BOARD_OWNER}/${BOARD_REPOSITORY}/issues/${ISSUE}#issuecomment-${4000 + index}`,
  ...(typeof comment === 'string' ? { body: comment } : comment),
});

// The card read's reply, oldest comment first, as `gh issue view --json state,assignees,comments` gives it.
/** @param {{ state?: string, assignees?: string[], comments?: (string | object)[] }} [options] */
function cardReply({ state = 'OPEN', assignees = [], comments = [] } = {}) {
  return JSON.stringify({
    state,
    assignees: assignees.map((login) => ({ id: `U_${login}`, login, name: '' })),
    comments: comments.map(commentOf),
  });
}

const boardNode = (owner, number, column) => ({
  project: { number, owner: { login: owner } },
  fieldValueByName: column === null ? null : { name: column },
});

// The board read's reply. By default the card is also on another project of the same owner whose
// column is null, which the skill allows.
function boardReply({ nodes = [boardNode(BOARD_OWNER, 9, null), boardNode(BOARD_OWNER, BOARD_PROJECT_NUMBER, 'Ready')], totalCount = nodes.length } = {}) {
  return JSON.stringify({ data: { repository: { issue: { projectItems: { totalCount, nodes } } } } });
}

// A call that would change the card: an assignee edit, a posted comment or a board move.
const isWrite = (args) =>
  (args[0] === 'issue' && ['edit', 'comment'].includes(args[1])) ||
  args.includes('item-edit') ||
  args.includes('POST') ||
  args.some((arg) => /issues\/\d+\/comments/.test(arg) || /^query=\s*mutation\b/.test(arg));

// The claim's writes and its confirming read. The session's machine is `omarchy`, and its clock
// reads 21:38 and 59.999 seconds, which `date -u +%Y-%m-%dT%H:%MZ` prints as 21:38, never 21:39.
const REPO = `${BOARD_OWNER}/${BOARD_REPOSITORY}`;
const CLOCK = () => new Date('2026-11-10T21:38:59.999Z');
const CARD_READ = ['issue', 'view', String(ISSUE), '--repo', REPO, '--json', 'state,assignees,comments'];
const claimBody = (runtime) => `Claim: omarchy, ${runtime}, 2026-11-10T21:38Z`;

// The board's Status field and the card's item on it, as the two GraphQL reads `moveCards` makes
// return them; the card sits in Ready, so the move edits it.
const STATUS_FIELD_REPLY = JSON.stringify({ data: { [BOARD_OWNER_TYPE]: { projectV2: { id: 'PVT_board', field: { id: 'PVTSSF_status', options: [
  { id: 'opt-backlog', name: 'Backlog' },
  { id: 'opt-ready', name: 'Ready' },
  { id: 'opt-inprogress', name: 'In progress' },
  { id: 'opt-awaiting', name: 'Awaiting push' },
  { id: 'opt-inreview', name: 'In review' },
  { id: 'opt-done', name: 'Done' },
] } } } } });
const BOARD_ITEM_REPLY = JSON.stringify({ data: { repository: { issue: { id: 'I_kwDOcard616', projectItems: { totalCount: 2, nodes: [
  { id: 'PVTI_elsewhere', isArchived: false, project: { number: 9, owner: { login: BOARD_OWNER } }, value: null },
  { id: 'PVTI_card616', isArchived: false, project: { number: BOARD_PROJECT_NUMBER, owner: { login: BOARD_OWNER } }, value: { name: 'Ready' } },
] } } } } });

const ITEM_EDIT = ['project', 'item-edit', '--id', 'PVTI_card616', '--project-id', 'PVT_board', '--field-id', 'PVTSSF_status', '--single-select-option-id', 'opt-inprogress'];
const ASSIGN = ['issue', 'edit', String(ISSUE), '--repo', REPO, '--add-assignee', '@me'];
const postClaim = (runtime) => ['api', '-X', 'POST', `repos/${REPO}/issues/${ISSUE}/comments`, '-f', `body=${claimBody(runtime)}`];
const claimWrites = (runtime) => [ITEM_EDIT, ASSIGN, postClaim(runtime)];

// GitHub's "Create an issue comment" reply for the posted body; `id: null` leaves the id out.
const OWN_ID = 4123456789;
const OWN_URL = `https://github.com/${REPO}/issues/${ISSUE}#issuecomment-${OWN_ID}`;
/** @param {string} body @param {{ id?: number | null }} [options] */
function commentCreated(body, { id = OWN_ID } = {}) {
  return JSON.stringify({
    ...(id === null ? {} : { id }),
    node_id: 'IC_kwDOown',
    url: `https://api.github.com/repos/${REPO}/issues/comments/${OWN_ID}`,
    html_url: OWN_URL,
    body,
    user: { login: 'carol', id: 1001, type: 'User' },
    created_at: '2026-11-10T21:38:59Z',
    updated_at: '2026-11-10T21:38:59Z',
    issue_url: `https://api.github.com/repos/${REPO}/issues/${ISSUE}`,
    author_association: 'OWNER',
  });
}

// The session's own claim as the card read shows it, and a claim another session posted.
const ownClaim = (body) => ({ id: 'IC_kwDOown', body, createdAt: '2026-11-10T21:38:59Z', url: OWN_URL });
const FOREIGN_CLAIM = {
  id: 'IC_kwDOforeign',
  author: { login: 'dave' },
  body: 'Claim: elsewhere, Codex, 2026-11-10T21:38Z',
  createdAt: '2026-11-10T21:38:58Z',
  url: `https://github.com/${REPO}/issues/${ISSUE}#issuecomment-4123456700`,
};

// The card read after the claim: the card read before it, with the session's account assigned
// and the comments given added after the existing ones, in that order.
function withComments(card, ...comments) {
  const reply = JSON.parse(card);
  if (!reply.assignees.some((a) => a.login === 'carol')) reply.assignees.push({ id: 'U_carol', login: 'carol', name: '' });
  reply.comments.push(...comments.map((comment, i) => commentOf(comment, reply.comments.length + i)));
  return JSON.stringify(reply);
}

// The configured board's identity, which the claim fake answers by default.
const CONFIGURED_IDENTITY = { owner: BOARD_OWNER, ownerType: BOARD_OWNER_TYPE, project: BOARD_PROJECT_NUMBER, repository: BOARD_REPOSITORY };

// Answers this card's reads and writes on the board `identity` names, each with its reply or by
// throwing the error given; every other call is recorded and fails. The card read answers `card`
// until a claim is posted, then `after`; `post` and `after` may be functions of the posted body.
// `statusField` and `boardItem` are that board's replies to the two reads the move makes.
function boardExec({
  card = cardReply(),
  board = boardReply(),
  move = '',
  assign = `https://github.com/${REPO}/issues/${ISSUE}\n`,
  post = (body) => commentCreated(body),
  after = (body) => withComments(card, ownClaim(body)),
  identity = CONFIGURED_IDENTITY,
  statusField = STATUS_FIELD_REPLY,
  boardItem = BOARD_ITEM_REPLY,
}) {
  const calls = [];
  let posted = null;
  const answer = (reply, body) => {
    const value = typeof reply === 'function' ? reply(body) : reply;
    if (value instanceof Error) throw value;
    return value;
  };
  const exec = (args) => {
    calls.push(args);
    const text = args.join(' ');
    // GitHub logins and repository names ignore letter case.
    const names = (word) => new RegExp(`(^|[^\\w-])${word}([^\\w-]|$)`, 'i').test(text);
    const thisCard = names(String(ISSUE)) && names(identity.owner) && names(identity.repository);
    const graphql = args[0] === 'api' && args[1] === 'graphql' && !isWrite(args);
    if (args[0] === 'issue' && args[1] === 'view' && thisCard) return posted === null ? answer(card) : answer(after, posted);
    if (graphql && text.includes(`projectV2(number:${identity.project})`) && names(identity.owner)) return statusField;
    if (graphql && thisCard && text.includes('isArchived')) return boardItem;
    if (graphql && thisCard && text.includes('projectItems')) return answer(board);
    if (args[0] === 'project' && args[1] === 'item-edit') return answer(move);
    if (args[0] === 'issue' && args[1] === 'edit' && thisCard) return answer(assign);
    if (args[0] === 'api' && args.includes('POST') && thisCard) {
      const body = args.find((arg) => arg.startsWith('body='))?.slice('body='.length);
      const reply = answer(post, body);
      posted = body;
      return reply;
    }
    throw new Error(`unexpected gh call ${JSON.stringify(args)}`);
  };
  return { calls, exec };
}

const MODES = ['--check', ...RUNTIMES];

function judge(scenario, mode) {
  const sink = outputSink();
  const { exec, calls } = boardExec(scenario);
  const intake = scenario.intake ?? intakeFile();
  const args = [String(ISSUE), '--intake', intake, ...(mode === '--check' ? ['--check'] : ['--runtime', mode])];
  const status = main(args, { ghExec: exec, output: sink, tracker: 'github', hostname: 'omarchy', now: CLOCK });
  return { status, calls, stdout: sink.stdout, stderr: sink.stderr };
}

/** @typedef {{ check: [number, string], claim: [number, string], writes?: (runtime: string) => string[][] }} ClaimExpectation */

// Judges the scenario in `--check` and in claim mode for every runtime, each expecting its exit,
// an `outcome:` last line naming its outcome, and exactly the writes given: none for `--check`.
/** @param {object} scenario @param {ClaimExpectation} expected */
function assertJudged(scenario, { check, claim, writes = () => [] }) {
  for (const mode of MODES) {
    const [status, outcome] = mode === '--check' ? check : claim;
    const result = judge(scenario, mode);
    assert.equal(result.status, status, `${mode}: ${result.stdout}${result.stderr}`);
    assert.match(result.stdout, new RegExp(`(^|\\n)outcome: ${outcome}: [^\\n]+\\n$`), mode);
    assert.deepEqual(result.calls.filter(isWrite), mode === '--check' ? [] : writes(mode), mode);
  }
}

// Claim mode on a free card makes the claim's three writes and holds the card.
const FREE = /** @satisfies {ClaimExpectation} */ ({ check: [0, 'Free'], claim: [0, 'Free'], writes: claimWrites });
const NOT_FREE = /** @satisfies {ClaimExpectation} */ ({ check: [3, 'Not free'], claim: [3, 'Not free'] });
const UNCONFIRMED = /** @satisfies {ClaimExpectation} */ ({ check: [2, 'Could not confirm'], claim: [2, 'Could not confirm'] });

test('board-claim judges a card with no claim Free: --check exits 0 and claim mode claims it', () => {
  assertJudged({}, FREE);
});

test('board-claim --check needs no hostname: a free card exits 0 whatever the hostname', () => {
  const sink = outputSink();
  const { exec } = boardExec({});
  const status = main([String(ISSUE), '--intake', intakeFile(), '--check'], { ghExec: exec, output: sink, tracker: 'github', hostname: 'bad host' });
  assert.equal(status, 0, sink.stdout + sink.stderr);
});

test('board-claim judges a card whose newest claim is the one the intake shows Free', () => {
  assertJudged({
    intake: intakeFile({ section: cardSection({ assignees: '@carol', claim: ['claim: comment 2 of 3', `| ${CLAIM}`] }) }),
    card: cardReply({ assignees: ['carol'], comments: ['Picked up for a look.', `${CLAIM}\nWorking in job/616.`, 'Parked for now.'] }),
  }, FREE);
});

test('board-claim judges a card whose long claim line the intake folded Free', () => {
  assertJudged({
    intake: intakeFile({ section: cardSection({ claim: ['claim: comment 1 of 1', ...LONG_CLAIM_LINES] }) }),
    card: cardReply({ comments: [`${LONG_CLAIM}\nsecond line`] }),
  }, FREE);
});

test('board-claim judges a card whose assignees are the same in another order Free', () => {
  assertJudged({
    intake: intakeFile({ section: cardSection({ assignees: '@alice, @bob' }) }),
    card: cardReply({ assignees: ['bob', 'alice'] }),
  }, FREE);
});

test('board-claim judges a card with a comment that is not a claim added since intake Free', () => {
  assertJudged({
    intake: intakeFile({ section: cardSection({ claim: ['claim: comment 1 of 1', `| ${CLAIM}`] }) }),
    card: cardReply({ comments: [CLAIM, 'A note added after the intake.'] }),
  }, FREE);
});

test('board-claim judges Free the claim lines the intake renders for the same comments', () => {
  const comments = ['A note.', ` \t${LONG_CLAIM}\r\nsecond line`, 'Later note.'];
  const claim = claimLines({ comments, commentCount: comments.length, commentsUnavailable: null });
  assertJudged({ intake: intakeFile({ section: cardSection({ claim }) }), card: cardReply({ comments }) }, FREE);
});

test('board-claim judges a closed card Not free', () => {
  assertJudged({ card: cardReply({ state: 'CLOSED' }) }, NOT_FREE);
});

test('board-claim judges a card whose column differs from the intake Not free', () => {
  assertJudged({ board: boardReply({ nodes: [boardNode(BOARD_OWNER, BOARD_PROJECT_NUMBER, 'In progress')] }) }, NOT_FREE);
});

test('board-claim judges a card with an assignee added since intake Not free', () => {
  assertJudged({ card: cardReply({ assignees: ['alice'] }) }, NOT_FREE);
});

test('board-claim judges a card with an assignee gone since intake Not free', () => {
  assertJudged({
    intake: intakeFile({ section: cardSection({ assignees: '@alice, @bob' }) }),
    card: cardReply({ assignees: ['bob'] }),
  }, NOT_FREE);
});

test('board-claim judges a card with a new claim since intake Not free', () => {
  assertJudged({ card: cardReply({ comments: ['Claim: elsewhere, Codex, 2026-11-10T21:40Z'] }) }, NOT_FREE);
  assertJudged({
    intake: intakeFile({ section: cardSection({ claim: ['claim: comment 1 of 1', `| ${CLAIM}`] }) }),
    card: cardReply({ comments: [CLAIM, 'Claim: elsewhere, Codex, 2026-11-10T21:40Z'] }),
  }, NOT_FREE);
});

test('board-claim judges a card whose newest claim has a different first line Not free', () => {
  assertJudged({
    intake: intakeFile({ section: cardSection({ claim: ['claim: comment 1 of 1', `| ${CLAIM}`] }) }),
    card: cardReply({ comments: ['Claim: omarchy, Codex, 2026-11-10T21:10Z'] }),
  }, NOT_FREE);
  // The difference lies only in the part the intake folded onto its `|+ ` line.
  assertJudged({
    intake: intakeFile({ section: cardSection({ claim: ['claim: comment 1 of 1', ...LONG_CLAIM_LINES] }) }),
    card: cardReply({ comments: [`${LONG_PREFIX}${'x'.repeat(990)} tale`] }),
  }, NOT_FREE);
});

test('board-claim judges a card with a whitespace-led Needs owner comment Not free', () => {
  assertJudged({ card: cardReply({ comments: [' \n\tNeeds owner: which board should this use?'] }) }, NOT_FREE);
});

test('board-claim cannot confirm a card whose card read fails', () => {
  assertJudged({ card: new Error('gh: HTTP 502') }, UNCONFIRMED);
});

test('board-claim cannot confirm a card whose board read fails', () => {
  assertJudged({ board: new Error('gh: HTTP 502') }, UNCONFIRMED);
});

test('board-claim cannot confirm a card when a read returns malformed JSON', () => {
  assertJudged({ card: '{"state":"OPEN","assignees":[' }, UNCONFIRMED);
  assertJudged({ board: '{"data":{"repository":{"issue":' }, UNCONFIRMED);
});

test('board-claim cannot confirm a card whose boards count differs from its board lines', () => {
  assertJudged({ board: boardReply({ nodes: [boardNode(BOARD_OWNER, BOARD_PROJECT_NUMBER, 'Ready')], totalCount: 2 }) }, UNCONFIRMED);
});

test('board-claim cannot confirm a card on no project matching the configured board', () => {
  assertJudged({ board: boardReply({ nodes: [boardNode(BOARD_OWNER, 9, 'Ready'), boardNode('someone-else', BOARD_PROJECT_NUMBER, 'Ready')] }) }, UNCONFIRMED);
});

test('board-claim cannot confirm a card with two board lines matching the configured board', () => {
  assertJudged({ board: boardReply({ nodes: [boardNode(BOARD_OWNER, BOARD_PROJECT_NUMBER, 'Ready'), boardNode(BOARD_OWNER, BOARD_PROJECT_NUMBER, 'Ready')] }) }, UNCONFIRMED);
});

test('board-claim cannot confirm a card whose matching board line has a blank column', () => {
  for (const column of [null, '', '  ']) {
    assertJudged({ board: boardReply({ nodes: [boardNode(BOARD_OWNER, BOARD_PROJECT_NUMBER, column)] }) }, UNCONFIRMED);
  }
});

test('board-claim cannot confirm a card when the intake file is missing', () => {
  assertJudged({ intake: join(scratch, 'no-such-intake.txt') }, UNCONFIRMED);
});

test('board-claim cannot confirm a card when the intake names a different board', () => {
  for (const board of [
    `Board someone-else/${BOARD_REPOSITORY} project ${BOARD_PROJECT_NUMBER} — Backlog/Ready: 2 of 2 item(s)`,
    `Board ${BOARD_OWNER}/other-repo project ${BOARD_PROJECT_NUMBER} — Backlog/Ready: 2 of 2 item(s)`,
    `Board ${BOARD_OWNER}/${BOARD_REPOSITORY} project ${BOARD_PROJECT_NUMBER + 1} — Backlog/Ready: 2 of 2 item(s)`,
  ]) {
    assertJudged({ intake: intakeFile({ board }) }, UNCONFIRMED);
  }
});

test('board-claim cannot confirm a card when the intake end line is wrong or missing', () => {
  for (const intake of [intakeFile({ endShift: 1 }), intakeFile({ endShift: -1 }), intakeFile({ endLine: false })]) {
    assertJudged({ intake }, UNCONFIRMED);
  }
});

test('board-claim cannot confirm a card the intake has no section for', () => {
  assertJudged({ intake: intakeFile({ section: null }) }, UNCONFIRMED);
});

test('board-claim cannot confirm a card whose intake claim line is UNAVAILABLE', () => {
  const claim = ['claim: UNAVAILABLE — no Claim in the newest 100 of 140 comment(s) and the older ones were not read'];
  assertJudged({ intake: intakeFile({ section: cardSection({ claim }) }) }, UNCONFIRMED);
});

// The claim: the move to In progress, the assignee and the `Claim:` comment, in that order, then the
// card read again. Of the claims that read shows and the read before the claim did not, the first
// in GitHub's comment order holds the card.

// A call as the claim sequence names it: a read by its role, a write by its exact arguments.
function callKind(args) {
  if (isDeepStrictEqual(args, CARD_READ)) return 'card read';
  const text = args.join(' ');
  if (args[0] === 'api' && args[1] === 'graphql' && text.includes('projectV2(number:')) return 'status field';
  if (args[0] === 'api' && args[1] === 'graphql' && text.includes('isArchived')) return 'board item';
  if (args[0] === 'api' && args[1] === 'graphql' && text.includes('projectItems')) return 'board read';
  return args;
}

// The `wrote:` lines name the writes made, in order: the move, the assignee, then the claim comment.
function assertWrote(stdout, runtime, count) {
  const lines = stdout.split('\n').filter((line) => line.startsWith('wrote: '));
  assert.equal(lines.length, count, stdout);
  if (count > 0) assert.match(lines[0], /In progress/);
  if (count > 1) assert.match(lines[1], /@me/);
  if (count > 2) assert.ok(lines[2].includes(claimBody(runtime)), lines[2]);
}

const outcomeLine = (outcome) => new RegExp(`(^|\\n)outcome: ${outcome}: [^\\n]+\\n$`);

test('board-claim claims a free card: the move, the assignee and the claim comment in order, then the card read again, exit 0 Free', () => {
  for (const runtime of RUNTIMES) {
    const { status, calls, stdout, stderr } = judge({}, runtime);
    assert.equal(status, 0, `${runtime}: ${stdout}${stderr}`);
    const kinds = calls.map(callKind);
    assert.deepEqual(kinds.slice(0, 2).sort(), ['board read', 'card read'], runtime);
    assert.deepEqual(kinds.slice(2), ['status field', 'board item', ITEM_EDIT, ASSIGN, postClaim(runtime), 'card read'], runtime);
    assert.match(stdout, /^(before: [^\n]+\n)+(intake: [^\n]+\n)+(wrote: [^\n]+\n){3}(after: [^\n]+\n)+outcome: Free: [^\n]+\n$/, runtime);
    assertWrote(stdout, runtime, 3);
    const wroteClaim = stdout.split('\n').find((line) => line.startsWith('wrote: ') && line.includes(claimBody(runtime)));
    assert.ok(wroteClaim, stdout);
    assert.ok(wroteClaim.includes(OWN_URL), stdout);
    assert.ok(stdout.split('\n').some((line) => line.startsWith('after: ') && line.includes(OWN_URL)), stdout);
  }
});

test('board-claim elects one of two same-runtime contenders', () => {
  const intake = intakeFile();
  const args = [String(ISSUE), '--intake', intake, '--runtime', 'Codex'];
  const comments = [];
  let column = 'Ready';
  let assigned = false;
  let herdr;
  const manualOutput = outputSink();
  const herdrOutput = outputSink();
  const fallback = boardExec({}).exec;
  const addresses = [OWN_URL, `https://github.com/${REPO}/issues/${ISSUE}#issuecomment-${OWN_ID + 1}`];
  const exec = (args) => {
    const kind = callKind(args);
    if (kind === 'card read') return cardReply({ assignees: assigned ? ['carol'] : [], comments });
    if (kind === 'board read') return boardReply({ nodes: [boardNode(BOARD_OWNER, BOARD_PROJECT_NUMBER, column)] });
    if (kind === 'board item') {
      const reply = JSON.parse(BOARD_ITEM_REPLY);
      reply.data.repository.issue.projectItems.nodes[1].value.name = column;
      return JSON.stringify(reply);
    }
    if (isDeepStrictEqual(args, ITEM_EDIT)) { column = 'In progress'; return ''; }
    if (isDeepStrictEqual(args, ASSIGN)) { assigned = true; return ''; }
    if (args[0] === 'api' && args.includes('POST')) {
      const body = args.find((arg) => arg.startsWith('body=')).slice(5);
      const index = comments.length;
      const url = addresses[index];
      comments.push({ body, url });
      return JSON.stringify({ ...JSON.parse(commentCreated(body, { id: OWN_ID + index })), html_url: url });
    }
    return fallback(args);
  };
  const deps = { tracker: 'github', hostname: 'omarchy', now: CLOCK };
  const manualExec = (call) => {
    if (callKind(call) === 'status field') {
      herdr = main(args, { ...deps, ghExec: exec, output: herdrOutput });
    }
    return exec(call);
  };
  const manual = main(args, { ...deps, ghExec: manualExec, output: manualOutput });
  assert.equal(herdr, 0, herdrOutput.stdout + herdrOutput.stderr);
  assert.equal(manual, 4, manualOutput.stdout + manualOutput.stderr);
  assert.deepEqual(comments.map(({ body }) => body), [claimBody('Codex'), claimBody('Codex')]);
  assert.ok(herdrOutput.stdout.split('\n').includes(`wrote: ${JSON.stringify(['claim', claimBody('Codex'), addresses[0]])}`));
  const outcomeAddress = (stdout, expectedOutcome) => {
    const outcome = stdout.match(outcomeLine(expectedOutcome))?.[0];
    const addressesInOutcome = outcome?.match(/https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/issues\/\d+#issuecomment-\d+(?![A-Za-z0-9_/?#=-])/g) ?? [];
    assert.equal(addressesInOutcome.length, 1, outcome);
    return addressesInOutcome[0];
  };
  assert.equal(outcomeAddress(herdrOutput.stdout, 'Free'), addresses[0]);
  assert.ok(manualOutput.stdout.split('\n').includes(`wrote: ${JSON.stringify(['claim', claimBody('Codex'), addresses[1]])}`));
  assert.equal(outcomeAddress(manualOutput.stdout, 'Another claim is first'), addresses[0]);
});

test('board-claim exits 4 Another claim is first when a new claim precedes its own', () => {
  const { status, calls, stdout } = judge({ after: (body) => withComments(cardReply(), FOREIGN_CLAIM, ownClaim(body)) }, 'Codex');
  assert.equal(status, 4, stdout);
  assert.match(stdout, outcomeLine('Another claim is first'));
  assertWrote(stdout, 'Codex', 3);
  assert.deepEqual(calls.filter(isWrite), claimWrites('Codex'));
});

test('board-claim exits 0 Free when its own claim precedes another new claim', () => {
  const { status, stdout } = judge({ after: (body) => withComments(cardReply(), ownClaim(body), FOREIGN_CLAIM) }, 'Codex');
  assert.equal(status, 0, stdout);
  assert.match(stdout, outcomeLine('Free'));
});

test('board-claim ignores a claim the read before the claim already showed', () => {
  const card = cardReply({ comments: [CLAIM] });
  const { status, stdout } = judge({
    intake: intakeFile({ section: cardSection({ claim: ['claim: comment 1 of 1', `| ${CLAIM}`] }) }),
    card,
    after: (body) => withComments(card, ownClaim(body)),
  }, 'Codex');
  assert.equal(status, 0, stdout);
  assert.match(stdout, outcomeLine('Free'));
});

test('board-claim judges which claim is first by GitHub\'s comment order, not by createdAt', () => {
  const later = { ...FOREIGN_CLAIM, createdAt: '2026-11-10T21:39:30Z' };
  const first = judge({ after: (body) => withComments(cardReply(), later, ownClaim(body)) }, 'Codex');
  assert.equal(first.status, 4, first.stdout);
  assert.match(first.stdout, outcomeLine('Another claim is first'));

  const earlier = { ...FOREIGN_CLAIM, createdAt: '2026-11-10T21:37:00Z' };
  const second = judge({ after: (body) => withComments(cardReply(), ownClaim(body), earlier) }, 'Codex');
  assert.equal(second.status, 0, second.stdout);
  assert.match(second.stdout, outcomeLine('Free'));
});

test('board-claim exits 5 when the move write fails, naming no write and making no other', () => {
  const { status, calls, stdout } = judge({ move: new Error('gh: HTTP 502') }, 'Codex');
  assert.equal(status, 5, stdout);
  assert.match(stdout, outcomeLine('Could not confirm'));
  assertWrote(stdout, 'Codex', 0);
  assert.deepEqual(calls.filter(isWrite), [ITEM_EDIT]);
});

test('board-claim exits 5 when the assignee write fails, naming only the move and posting no claim', () => {
  const { status, calls, stdout } = judge({ assign: new Error('gh: HTTP 422 could not add assignee') }, 'Codex');
  assert.equal(status, 5, stdout);
  assert.match(stdout, outcomeLine('Could not confirm'));
  assertWrote(stdout, 'Codex', 1);
  assert.deepEqual(calls.filter(isWrite), [ITEM_EDIT, ASSIGN]);
});

test('board-claim exits 5 when posting the claim fails, naming the move and the assignee', () => {
  const { status, calls, stdout } = judge({ post: new Error('gh: HTTP 502') }, 'Codex');
  assert.equal(status, 5, stdout);
  assert.match(stdout, outcomeLine('Could not confirm'));
  assertWrote(stdout, 'Codex', 2);
  assert.deepEqual(calls.filter(isWrite), claimWrites('Codex'));
});

test('board-claim exits 5 when the posted claim\'s reply has no id, naming all three writes', () => {
  const { status, calls, stdout } = judge({ post: (body) => commentCreated(body, { id: null }) }, 'Codex');
  assert.equal(status, 5, stdout);
  assert.match(stdout, outcomeLine('Could not confirm'));
  assertWrote(stdout, 'Codex', 3);
  assert.deepEqual(calls.filter(isWrite), claimWrites('Codex'));
});

test('board-claim exits 5 when the card read after the claim fails, naming all three writes', () => {
  const { status, calls, stdout } = judge({ after: new Error('gh: HTTP 502') }, 'Codex');
  assert.equal(status, 5, stdout);
  assert.match(stdout, outcomeLine('Could not confirm'));
  assertWrote(stdout, 'Codex', 3);
  assert.deepEqual(calls.filter(isWrite), claimWrites('Codex'));
  assert.equal(callKind(calls.at(-1)), 'card read');
});

test('board-claim exits 5 when the card read after the claim returns malformed JSON, naming all three writes', () => {
  const { status, calls, stdout } = judge({ after: '{"state":"OPEN","assignees":[' }, 'Codex');
  assert.equal(status, 5, stdout);
  assert.match(stdout, outcomeLine('Could not confirm'));
  assertWrote(stdout, 'Codex', 3);
  assert.deepEqual(calls.filter(isWrite), claimWrites('Codex'));
  assert.equal(callKind(calls.at(-1)), 'card read');
});

test('board-claim exits 5 when the card read after the claim lacks its own claim, naming all three writes', () => {
  for (const after of [cardReply(), withComments(cardReply(), FOREIGN_CLAIM)]) {
    const { status, calls, stdout } = judge({ after }, 'Codex');
    assert.equal(status, 5, stdout);
    assert.match(stdout, outcomeLine('Could not confirm'));
    assertWrote(stdout, 'Codex', 3);
    assert.deepEqual(calls.filter(isWrite), claimWrites('Codex'));
  }
});

// The real command through a fake `gh` that logs every invocation and answers this card's reads
// and the claim's writes with the replies its environment carries. Once a claim is posted, the
// card read adds it, with the posted body, at the address the posted reply gives.
const fakeGh = installFakeGh('board-claim-', `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const earlier = fs.readFileSync(process.env.FAKE_GH_CALLS, 'utf8').split('\\n').filter(Boolean).map((line) => JSON.parse(line));
fs.appendFileSync(process.env.FAKE_GH_CALLS, JSON.stringify(args) + '\\n');
const text = args.join(' ');
const bodyOf = (call) => call.find((arg) => arg.startsWith('body=')).slice('body='.length);
const posted = earlier.find((call) => call[0] === 'api' && call.includes('POST'));
const created = JSON.parse(process.env.FAKE_GH_COMMENT);
if (args[0] === 'issue' && args[1] === 'view') {
  const card = JSON.parse(process.env.FAKE_GH_CARD);
  if (posted) {
    card.assignees.push({ id: 'U_carol', login: 'carol', name: '' });
    card.comments.push({ id: 'IC_kwDOown', author: { login: 'carol' }, authorAssociation: 'OWNER', body: bodyOf(posted), createdAt: created.created_at, url: created.html_url });
  }
  process.stdout.write(JSON.stringify(card));
} else if (args[0] === 'api' && args[1] === 'graphql' && text.includes('projectV2(number:')) {
  process.stdout.write(process.env.FAKE_GH_STATUS_FIELD);
} else if (args[0] === 'api' && args[1] === 'graphql' && text.includes('isArchived')) {
  process.stdout.write(process.env.FAKE_GH_BOARD_ITEM);
} else if (args[0] === 'api' && args[1] === 'graphql' && !text.includes('mutation')) {
  process.stdout.write(process.env.FAKE_GH_BOARD);
} else if (args[0] === 'project' && args[1] === 'item-edit') {
  process.stdout.write('');
} else if (args[0] === 'issue' && args[1] === 'edit') {
  process.stdout.write(process.env.FAKE_GH_ISSUE_URL + '\\n');
} else if (args[0] === 'api' && args.includes('POST')) {
  process.stdout.write(JSON.stringify({ ...created, body: bodyOf(args) }));
} else {
  process.stderr.write('unexpected gh invocation');
  process.exitCode = 2;
}
`);
after(() => fakeGh.cleanup());

function runProcess(args) {
  const callsFile = fakeGh.newCallsFile();
  writeFileSync(callsFile, '');
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: fakeGh.env({
      FAKE_GH_CALLS: callsFile,
      FAKE_GH_CARD: cardReply(),
      FAKE_GH_BOARD: boardReply(),
      FAKE_GH_STATUS_FIELD: STATUS_FIELD_REPLY,
      FAKE_GH_BOARD_ITEM: BOARD_ITEM_REPLY,
      FAKE_GH_ISSUE_URL: `https://github.com/${REPO}/issues/${ISSUE}`,
      FAKE_GH_COMMENT: commentCreated(''),
    }),
  });
  const calls = readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { result, calls };
}

test('board-claim as a process: --check on a free card makes the card read and the board read and exits 0 Free', () => {
  const { result, calls } = runProcess([String(ISSUE), '--intake', intakeFile(), '--check']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^outcome: Free: /m);
  assert.ok(calls.some((args) => args[0] === 'issue' && args[1] === 'view'), JSON.stringify(calls));
  assert.ok(calls.some((args) => args[0] === 'api' && args[1] === 'graphql'), JSON.stringify(calls));
  assert.deepEqual(calls.filter(isWrite), []);
});

test('board-claim as a process: claim mode on a free card moves it, assigns it, posts the claim and exits 0 Free', () => {
  const { result, calls } = runProcess([String(ISSUE), '--intake', intakeFile(), '--runtime', 'Codex']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /(^|\n)outcome: Free: [^\n]+\n$/);
  const writes = calls.filter(isWrite);
  assert.deepEqual(writes.slice(0, 2), [ITEM_EDIT, ASSIGN], JSON.stringify(calls));
  assert.deepEqual(writes[2].slice(0, 5), postClaim('Codex').slice(0, 5), JSON.stringify(calls));
  // The real process takes its machine name and time from the host, so only their form is fixed.
  assert.match(writes[2][5], /^body=Claim: [A-Za-z0-9][A-Za-z0-9.-]*, Codex, \d{4}-\d\d-\d\dT\d\d:\d\dZ$/);
  assert.equal(writes.length, 3, JSON.stringify(calls));
  assert.deepEqual(calls.at(-1), CARD_READ);
});

test('board-claim as a process: --runtime "Codex " exits 1 and makes no gh call', () => {
  const { result, calls } = runProcess([String(ISSUE), '--intake', intakeFile(), '--runtime', 'Codex ']);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /--runtime must be exactly one of/);
  assert.deepEqual(calls, []);
});

// ── --project: the claim on a listed project's board ───────────────────────
// A home is a git repository whose `.agents/home-projects.json` lists one real clone with origin
// `Listed-Owner/listed-repo` on board `listed-owner` project 7, with no `coordinated` mark. GitHub logins ignore letter
// case, so the list's repository owner, its board owner and the board read's login `LISTED-OWNER` differ only by it. Repeated from
// board-move.test.mjs's `enrolledHome`, whose home is a toolkit copy its command runs from as a process.
const gitEnvironment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', env: gitEnvironment });
  assert.equal(result.status, 0, result.stderr);
}
const LISTED = { owner: 'listed-owner', ownerType: 'user', project: 7, repository: 'listed-repo' };
const LISTED_REPO = `Listed-Owner/${LISTED.repository}`;
const LISTED_LOGIN = LISTED.owner.toUpperCase();
/** @param {(clone: string) => string} listText the list file's text, given the clone's path */
function listedHome(listText) {
  const folder = mkdtempSync(join(scratch, 'home-'));
  const source = join(folder, 'source');
  const clone = join(folder, 'listed');
  const home = join(folder, 'home');
  git(['init', '-q', source]);
  git(['clone', '-q', source, clone]);
  git(['-C', clone, 'remote', 'set-url', 'origin', `https://github.com/${LISTED_REPO}.git`]);
  git(['init', '-q', home]);
  mkdirSync(join(home, '.agents'));
  writeFileSync(join(home, '.agents', 'home-projects.json'), listText(clone));
  return home;
}
const goodHome = listedHome((clone) => JSON.stringify({
  projects: [{ name: 'listed', path: clone, repository: LISTED_REPO, board: { tracker: 'github', owner: LISTED.owner, project: LISTED.project } }],
}));
const malformedHome = listedHome(() => '{"projects": [');

// The listed board's replies to the move's two reads, with hand-written project and item IDs that are not the
// configured board's.
const LISTED_STATUS_FIELD = JSON.stringify({ data: { user: { projectV2: { ...JSON.parse(STATUS_FIELD_REPLY).data[BOARD_OWNER_TYPE].projectV2, id: 'PVT_listed' } } } });
const LISTED_BOARD_ITEM = JSON.stringify({ data: { repository: { issue: { id: 'I_kwDOlisted616', projectItems: { totalCount: 1, nodes: [
  { id: 'PVTI_listed616', isArchived: false, project: { number: LISTED.project, owner: { login: LISTED_LOGIN } }, value: { name: 'Ready' } },
] } } } } });
// The intake's first line as board.mjs prints it for the entry: its board owner, then its repository's name.
const LISTED_BOARD_LINE = `Board ${LISTED.owner}/${LISTED.repository} project ${LISTED.project} — Backlog/Ready: 2 of 2 item(s)`;

// The claim from the home at `home`: card 616 is free both on the listed board and on the configured one, so a call
// the claim fake answers on the configured board succeeds, and only the recorded calls show which board was claimed
// on. The home's read of the listed board owner's account type answers User.
function claimFromHome(home, project) {
  const listed = boardExec({ board: boardReply({ nodes: [boardNode(LISTED_LOGIN, LISTED.project, 'Ready')] }), identity: LISTED, statusField: LISTED_STATUS_FIELD, boardItem: LISTED_BOARD_ITEM });
  const configured = boardExec({});
  const calls = [];
  const exec = (args) => {
    calls.push(args);
    if (isDeepStrictEqual(args, ['api', `users/${LISTED.owner}`, '--jq', '.type'])) return 'User\n';
    const text = args.join(' ');
    return (text.toLowerCase().includes(LISTED.owner) || text.includes('PVT_listed') ? listed : configured).exec(args);
  };
  const sink = outputSink();
  const args = [String(ISSUE), '--project', project, '--intake', intakeFile({ board: LISTED_BOARD_LINE }), '--runtime', 'Codex'];
  // The command resolves the home from its working directory, so the case runs there with no git variable set.
  const cwd = process.cwd();
  const saved = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('GIT_')));
  for (const name of Object.keys(saved)) delete process.env[name];
  process.chdir(home);
  let status;
  try {
    status = main(args, { ghExec: exec, output: sink, tracker: 'github', hostname: 'omarchy', now: CLOCK });
  } finally {
    process.chdir(cwd);
    Object.assign(process.env, saved);
  }
  return { status, calls, stdout: sink.stdout, stderr: sink.stderr };
}

test("board-claim: --project claims the card on the listed project's board and repository, never the home's", () => {
  const { status, calls, stdout, stderr } = claimFromHome(goodHome, 'listed');
  assert.equal(status, 0, `${stdout}${stderr}`);
  assert.match(stdout, outcomeLine('Free'));
  assert.deepEqual(calls.filter(isWrite), [
    ['project', 'item-edit', '--id', 'PVTI_listed616', '--project-id', 'PVT_listed', '--field-id', 'PVTSSF_status', '--single-select-option-id', 'opt-inprogress'],
    ['issue', 'edit', String(ISSUE), '--repo', LISTED_REPO, '--add-assignee', '@me'],
    ['api', '-X', 'POST', `repos/${LISTED_REPO}/issues/${ISSUE}/comments`, '-f', `body=${claimBody('Codex')}`],
  ]);
  assert.deepEqual(calls.at(-1), ['issue', 'view', String(ISSUE), '--repo', LISTED_REPO, '--json', 'state,assignees,comments']);
  const configured = new RegExp(`(^|[^\\w-])(${BOARD_OWNER}|${BOARD_REPOSITORY})([^\\w-]|$)|projectV2\\(number:${BOARD_PROJECT_NUMBER}\\)|PVT_board|PVTI_card616`);
  for (const call of calls) assert.doesNotMatch(call.join(' '), configured, JSON.stringify(call));
});

test('board-claim: --project with a malformed home list or an unlisted name is refused before any GitHub call', () => {
  /** @type {[string, string, RegExp][]} */
  const refused = [
    [malformedHome, 'listed', /home-projects\.json: the list is not JSON/],
    [goodHome, 'unlisted', /home-projects\.json: no project is named "unlisted"/],
  ];
  for (const [home, project, cause] of refused) {
    const { status, calls, stdout, stderr } = claimFromHome(home, project);
    assert.notEqual(status, 0, project);
    assert.match(stderr, cause, `${project}: ${stderr}`);
    assert.equal(stdout, '', project);
    assert.deepEqual(calls, [], project);
  }
});

// observeClaims: one observation of card 829, claimed on this machine `here` at CLAIMED, made at NOW. Each test builds
// its own integration checkout folder; `hc` answers as Herdr does (a listing with no labels, filtered by the labels
// asked for, and each record by `hc get`), the git runner answers as spawnSync does with `git worktree list
// --porcelain -z`, and the file readers are node:fs's own (`lstatSync` for the stat), each call recorded, unless a test
// passes its own `readDir` or `stat`.
const OBSERVED_CARD = 829;
const HERE = 'here';
const CLAIMED = '2026-11-25T08:00Z';
const CLAIMED_AT = '2026-11-25T08:00:00.000Z';
const NOW = new Date('2026-11-25T13:00:00.000Z');
const observeScratch = mkdtempSync(join(tmpdir(), 'observe-claims-'));
after(() => rmSync(observeScratch, { recursive: true, force: true }));

// A live job terminal of the card as `hc ls --json` lists it, launched from `cwd`.
const jobTerminal = (address, cwd) => ({ address, agent: 'claude', cwd, name: `fabraik-job-${OBSERVED_CARD}`, parent: 't1', state: 'live', turn: 1 });
// Its `hc get --json` record: a runtime in the foreground, or the shell a kept terminal holds once its program is gone.
const jobRecord = (address, cwd, foreground) => ({
  address, cwd, name: `fabraik-job-${OBSERVED_CARD}`, state: 'live', keep: true, pid: 4005,
  argv: foreground === 'bash' ? ['/usr/bin/bash'] : ['/usr/bin/env', 'claude'],
  foreground: { name: foreground, pid: 4005 },
  status: foreground === 'bash' ? null : { app: 'claude-code', state: 'working' },
  labels: { 'fabraik.role': 'job', 'fabraik.card': String(OBSERVED_CARD) },
});

// A receipt line as run-log writes it.
const receiptLine = (started, label, outcome, completed) =>
  `- ${started} | ${label} | \`["node","--test"]\` | ${outcome} | completed=${completed} | elapsedMs=1000.5 | rerunReason=\`null\` | temp=empty | scope=root | head=${'a'.repeat(40)} tree=dirty diff=0123456789abcdef`;

/** @typedef {{ number: number, body: string, comments?: string[], commentCount?: number, commentsUnavailable?: string | null, unavailable?: string }} ObservedDetail */
/**
 * @param {{ claim?: string, worktree?: boolean, secondTree?: boolean, detail?: ObservedDetail,
 *   hcReply?: (args: string[]) => Promise<{ code: number, stdout: string, stderr: string }>,
 *   readDir?: (path: string) => string[], stat?: (path: string) => { isFile(): boolean, mtime: Date } }} [options]
 */
function observing({ claim = `Claim: ${HERE}, Codex, ${CLAIMED}`, worktree = false, secondTree = false, detail, hcReply, readDir = readdirSync, stat = lstatSync } = {}) {
  const root = mkdtempSync(join(observeScratch, 'checkout-'));
  const tree = join(root, 'job-829');
  const calls = { hc: /** @type {string[][]} */ ([]), files: /** @type {string[][]} */ ([]) };
  const terminals = /** @type {object[]} */ ([]);
  const records = /** @type {Record<string, object>} */ ({});
  const listing = [
    `worktree ${root}`, `HEAD ${'a'.repeat(40)}`, 'branch refs/heads/main', '',
    ...(worktree ? [`worktree ${tree}`, `HEAD ${'b'.repeat(40)}`, `branch refs/heads/job/${OBSERVED_CARD}`, ''] : []),
    ...(secondTree ? [`worktree ${tree}-again`, `HEAD ${'c'.repeat(40)}`, `branch refs/heads/job/${OBSERVED_CARD}`, ''] : []),
  ].join('\0') + '\0';
  const rungit = () => ({ status: 0, stdout: listing, stderr: '' });
  const hc = async (args) => {
    calls.hc.push(args);
    if (hcReply) return hcReply(args);
    if (args[0] === 'ls') {
      const labelled = args.includes('fabraik.role=job') && args.includes(`fabraik.card=${OBSERVED_CARD}`);
      return { code: 0, stdout: JSON.stringify({ hidden_finished: 0, machines: [], terminals: labelled ? terminals : [] }), stderr: '' };
    }
    const record = records[args[1]];
    return args[0] === 'get' && record ? { code: 0, stdout: JSON.stringify(record), stderr: '' } : { code: 1, stdout: '', stderr: `no terminal ${args[1]}` };
  };
  const reader = (name, read) => (...params) => {
    calls.files.push([name, String(params[0])]);
    return read(...params);
  };
  const run = () => claimModule.observeClaims({
    claims: [{ number: OBSERVED_CARD, title: 'Observed card', status: 'In progress' }],
    details: new Map([[OBSERVED_CARD, detail ?? { number: OBSERVED_CARD, body: 'Outcome', comments: [claim], commentCount: 1, commentsUnavailable: null }]]),
    hostname: HERE, now: NOW, rungit, hc,
    readDir: reader('readDir', readDir), stat: reader('stat', stat), readFile: reader('readFile', readFileSync),
  });
  return { root, worklog: join(tree, '.claude', 'worklog'), calls, terminals, records, run };
}

// The observation of a checkable claim whose last activity is `activeAt`.
const checked = (liveness, activeAt, lastStep) =>
  new Map([[OBSERVED_CARD, { checkable: true, liveness, activeAt: new Date(activeAt), quietMs: NOW.getTime() - Date.parse(activeAt), lastStep }]]);

// A file in the worklog folder, last modified at `modified`.
function worklogFile(world, name, text, modified) {
  mkdirSync(world.worklog, { recursive: true });
  writeFileSync(join(world.worklog, name), text);
  utimesSync(join(world.worklog, name), new Date(modified), new Date(modified));
}

test('new behaviour: observeClaims reports a running Herdr job terminal launched from the integration checkout as running', async () => {
  const world = observing();
  world.terminals.push(jobTerminal('t5', world.root));
  world.records.t5 = jobRecord('t5', world.root, 'claude');
  assert.deepEqual(await world.run(), checked({ running: 't5' }, CLAIMED_AT, 'no job worktree here'));
});

test('new behaviour: observeClaims reports a kept job terminal holding only its shell as running null', async () => {
  const world = observing();
  world.terminals.push(jobTerminal('t5', world.root));
  world.records.t5 = jobRecord('t5', world.root, 'bash');
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no job worktree here'));
});

test('new behaviour: observeClaims ignores a labelled job terminal launched from another folder', async () => {
  const world = observing();
  const elsewhere = join(observeScratch, 'another-repository');
  world.terminals.push(jobTerminal('t5', elsewhere));
  world.records.t5 = jobRecord('t5', elsewhere, 'claude');
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no job worktree here'));
});

test('new behaviour: observeClaims reports hc missing from the machine as unavailable', async () => {
  const world = observing({ hcReply: async () => { throw Object.assign(new Error('spawn hc ENOENT'), { code: 'ENOENT', syscall: 'spawn hc' }); } });
  assert.deepEqual(await world.run(), checked({ unavailable: 'hc is not available' }, CLAIMED_AT, 'no job worktree here'));
});

test('new behaviour: observeClaims reports an hc ls reply that is not JSON as unavailable with its cause', async () => {
  const world = observing({ hcReply: async () => ({ code: 0, stdout: 'not json', stderr: '' }) });
  assert.deepEqual(await world.run(), checked({ unavailable: 'hc ls could not list the job terminals: unreadable reply' }, CLAIMED_AT, 'no job worktree here'));
});

test('new behaviour: observeClaims reports an hc ls listing whose terminals are not records with an address as unavailable', async () => {
  for (const terminals of [[{ address: '', state: 'live' }], [{ address: '   ', state: 'live' }], [{ state: 'live' }], [null]]) {
    const world = observing({ hcReply: async () => ({ code: 0, stdout: JSON.stringify({ hidden_finished: 0, machines: [], terminals }), stderr: '' }) });
    assert.deepEqual(await world.run(),
      checked({ unavailable: 'hc ls could not list the job terminals: unreadable reply' }, CLAIMED_AT, 'no job worktree here'), JSON.stringify(terminals));
  }
});

test('new behaviour: observeClaims judges every listed job terminal: an unreadable one hides neither a running one nor its own unknown', async () => {
  const unreadableRunning = observing();
  unreadableRunning.terminals.push(jobTerminal('t5', unreadableRunning.root), jobTerminal('t6', unreadableRunning.root));
  unreadableRunning.records.t6 = jobRecord('t6', unreadableRunning.root, 'claude');
  assert.deepEqual(await unreadableRunning.run(), checked({ running: 't6' }, CLAIMED_AT, 'no job worktree here'));

  const unreadableAfterShell = observing();
  unreadableAfterShell.terminals.push(jobTerminal('t5', unreadableAfterShell.root), jobTerminal('t6', unreadableAfterShell.root));
  unreadableAfterShell.records.t5 = jobRecord('t5', unreadableAfterShell.root, 'bash');
  assert.deepEqual(await unreadableAfterShell.run(),
    checked({ unavailable: 'hc get t6 could not tell whether it is running and its status: no terminal t6' }, CLAIMED_AT, 'no job worktree here'));

  const noFolder = observing();
  const { cwd, ...listed } = jobTerminal('t5', noFolder.root);
  noFolder.terminals.push(listed, jobTerminal('t6', noFolder.root));
  noFolder.records.t5 = jobRecord('t5', cwd, 'claude');
  noFolder.records.t6 = jobRecord('t6', noFolder.root, 'claude');
  assert.deepEqual(await noFolder.run(), checked({ running: 't6' }, CLAIMED_AT, 'no job worktree here'));
});

for (const [kind, claim, cause] of [
  ['a malformed claim time', `Claim: ${HERE}, Codex, t`, 'claim time unreadable'],
  ['a claim on another machine', `Claim: other-box, Codex, ${CLAIMED}`, 'claimed on other-box, Codex; this machine cannot check it'],
  ['a cloud claim', `Claim: ${HERE}, Claude Code cloud, ${CLAIMED}`, `claimed on ${HERE}, Claude Code cloud; this machine cannot check it`],
]) {
  test(`new behaviour: observeClaims finds ${kind} not checkable and reads neither Herdr nor the worklog`, async () => {
    const world = observing({ claim, worktree: true });
    worklogFile(world, 'job_829.md', `${receiptLine('2026-11-25T07:20:00.000Z', 's3 red', 'exit 1', '2026-11-25T07:21:05.000Z')}\n`, '2026-11-25T07:30:00.000Z');
    assert.deepEqual(await world.run(), new Map([[OBSERVED_CARD, { checkable: false, cause }]]));
    assert.deepEqual(world.calls.hc, []);
    assert.deepEqual(world.calls.files, []);
  });
}

test('new behaviour: observeClaims with no registered job worktree takes the claim time as the last activity', async () => {
  const world = observing();
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no job worktree here'));
});

test('new behaviour: observeClaims reports no step recorded where the job worktree holds no worklog', async () => {
  const world = observing({ worktree: true });
  worklogFile(world, 'job-829-plan.md', '# Plan\n', '2026-11-25T07:00:00.000Z');
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no step recorded'));
});

test('new behaviour: observeClaims skips corrupt receipt lines and shows the last valid receipt as the last step', async () => {
  const world = observing({ worktree: true });
  worklogFile(world, 'job_829.md', [
    '# Worklog',
    receiptLine('2026-11-25T07:10:00.000Z', 'first', 'exit 0', '2026-11-25T07:10:02.000Z'),
    receiptLine('2026-11-25T07:20:00.000Z', 's3 red', 'exit 1', '2026-11-25T07:21:05.000Z'),
    '- 2026-11-25T07:22:00.000Z | broken | `not json` | exit 0 | completed=2026-11-25T07:22:01.000Z | elapsedMs=1 | rerunReason=`null` | scope=root | head=abc tree=clean diff=none',
    '- 2026-11-25T07:23:00.000Z | cut | `["npm"]` | exit 0 | compl',
    'A note after the runs.',
    '',
  ].join('\n'), '2026-11-25T07:30:00.000Z');
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 's3 red, exit 1, completed 2026-11-25T07:21:05.000Z'));
});

test('new behaviour: observeClaims reports a worklog it cannot read with the error code', async () => {
  const world = observing({ worktree: true });
  mkdirSync(join(world.worklog, 'job_829.md'), { recursive: true });
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'worklog unreadable: not a regular file'));
});

test('evidence-required: observeClaims ignores a labelled job terminal running claude whose address is not a local Herdr terminal address', async () => {
  const world = observing();
  world.terminals.push(jobTerminal('m1:t5', world.root));
  world.records['m1:t5'] = jobRecord('m1:t5', world.root, 'claude');
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no job worktree here'));
});

test('evidence-required: observeClaims ignores a labelled job terminal that is not live although its record reads as running', async () => {
  const world = observing();
  world.terminals.push({ ...jobTerminal('t5', world.root), state: 'finished' });
  world.records.t5 = jobRecord('t5', world.root, 'claude');
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no job worktree here'));
});

for (const time of ['2026-11-25', '2026-11-25T07:00:00Z']) {
  test(`evidence-required: observeClaims finds a claim time ${time} that is not in the written form not checkable`, async () => {
    const world = observing({ claim: `Claim: ${HERE}, Codex, ${time}` });
    assert.deepEqual(await world.run(), new Map([[OBSERVED_CARD, { checkable: false, cause: 'claim time unreadable' }]]));
    assert.deepEqual(world.calls.hc, []);
  });
}

test('evidence-required: observeClaims finds a card whose comments could not be read not checkable with the reason', async () => {
  const unread = observing({ detail: { number: OBSERVED_CARD, body: 'Outcome', unavailable: 'gh is down' } });
  assert.deepEqual(await unread.run(), new Map([[OBSERVED_CARD, { checkable: false, cause: 'comments not read: gh is down' }]]));
  const partial = observing({ detail: { number: OBSERVED_CARD, body: 'Outcome', comments: [], commentCount: 0, commentsUnavailable: 'rate limited' } });
  assert.deepEqual(await partial.run(), new Map([[OBSERVED_CARD, { checkable: false, cause: 'comments not read: rate limited' }]]));
});

test('evidence-required: observeClaims reports no step recorded, last activity the claim time, where the job worktree has no worklog folder', async () => {
  const world = observing({ worktree: true });
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no step recorded'));
});

test('new behaviour: observeClaims takes the newest of the claim time and the worklog file times as the last activity', async () => {
  const world = observing({ worktree: true });
  worklogFile(world, 'job-829-plan.md', '# Plan\n', '2026-11-25T10:40:00.000Z');
  worklogFile(world, 'job_829.md', `${receiptLine('2026-11-25T10:14:00.000Z', 's3 green', 'exit 0', '2026-11-25T10:14:30.000Z')}\n`, '2026-11-25T10:15:00.000Z');
  assert.deepEqual(await world.run(), checked({ running: null }, '2026-11-25T10:40:00.000Z', 's3 green, exit 0, completed 2026-11-25T10:14:30.000Z'));
});

test('new behaviour: observeClaims skips a worklog entry that vanishes between listing and stat and still counts the newer file after it', async () => {
  const world = observing({
    worktree: true,
    readDir: () => ['gone.md', 'job-829-plan.md'],
    stat: (path) => {
      if (path.endsWith('gone.md')) throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${path}'`), { code: 'ENOENT' });
      return lstatSync(path);
    },
  });
  worklogFile(world, 'job-829-plan.md', '# Plan\n', '2026-11-25T11:00:00.000Z');
  assert.deepEqual(await world.run(), checked({ running: null }, '2026-11-25T11:00:00.000Z', 'no step recorded'));
});

test('new behaviour: observeClaims finds a claim whose worklog folder cannot be listed not checkable with the error code', async () => {
  const world = observing({
    worktree: true,
    readDir: (path) => { throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), { code: 'EACCES' }); },
  });
  assert.deepEqual(await world.run(), new Map([[OBSERVED_CARD, { checkable: false, cause: 'worklog unreadable: EACCES' }]]));
});

test('new behaviour: observeClaims reports a live local job terminal that hc ls gives no launch folder as unavailable', async () => {
  const world = observing();
  const { cwd, ...listed } = jobTerminal('t5', world.root);
  world.terminals.push(listed);
  world.records.t5 = jobRecord('t5', cwd, 'claude');
  assert.deepEqual(await world.run(), checked({ unavailable: 'hc ls gave job terminal t5 no launch folder' }, CLAIMED_AT, 'no job worktree here'));
});

test('new behaviour: observeClaims judges a job terminal hc ls lists live by its hc get record\'s own state: finished is running null, missing or unknown is unavailable', async () => {
  const finished = observing();
  finished.terminals.push(jobTerminal('t5', finished.root));
  finished.records.t5 = { ...jobRecord('t5', finished.root, 'claude'), state: 'finished' };
  assert.deepEqual(await finished.run(), checked({ running: null }, CLAIMED_AT, 'no job worktree here'));

  const missing = observing();
  missing.terminals.push(jobTerminal('t5', missing.root));
  const { state, ...stateless } = jobRecord('t5', missing.root, 'claude');
  missing.records.t5 = stateless;
  assert.deepEqual(await missing.run(),
    checked({ unavailable: 'hc get t5 could not tell whether it is running and its status: unreadable reply' }, CLAIMED_AT, 'no job worktree here'));

  for (const state of ['', 'starting']) {
    const unknown = observing();
    unknown.terminals.push(jobTerminal('t5', unknown.root));
    unknown.records.t5 = { ...jobRecord('t5', unknown.root, 'claude'), state };
    assert.deepEqual(await unknown.run(),
      checked({ unavailable: 'hc get t5 could not tell whether it is running and its status: unreadable reply' }, CLAIMED_AT, 'no job worktree here'),
      `hc get state ${JSON.stringify(state)} is not Herdr's live or finished`);
  }
});

test('new behaviour: observeClaims reports an hc get reply for another terminal as unavailable', async () => {
  const world = observing();
  world.terminals.push(jobTerminal('t5', world.root));
  world.records.t5 = jobRecord('t6', world.root, 'claude');
  assert.deepEqual(await world.run(), checked({ unavailable: 'hc get t5 returned another terminal' }, CLAIMED_AT, 'no job worktree here'));
});

test('evidence-required: observeClaims does not count a symlink in the worklog folder to a recently modified file elsewhere as activity', async (t) => {
  const world = observing({ worktree: true });
  const outside = join(world.root, 'outside.md');
  writeFileSync(outside, 'elsewhere\n');
  utimesSync(outside, new Date('2026-11-25T12:00:00.000Z'), new Date('2026-11-25T12:00:00.000Z'));
  mkdirSync(world.worklog, { recursive: true });
  try {
    symlinkSync(outside, join(world.worklog, 'linked.md'), 'file');
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code !== 'EPERM') throw error;
    t.skip(`this account cannot create a file symlink (${code})`);
    return;
  }
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no step recorded'));
});

test('new behaviour: observeClaims finds a job branch checked out in more than one worktree not checkable', async () => {
  const world = observing({ worktree: true, secondTree: true });
  assert.deepEqual(await world.run(), new Map([[OBSERVED_CARD, { checkable: false, cause: 'job/829 is checked out in more than one worktree' }]]));
});

test('new behaviour: observeClaims finds a claim time in the written form that is no calendar date not checkable', async () => {
  const world = observing({ claim: `Claim: ${HERE}, Codex, 2026-02-30T07:00Z` });
  assert.deepEqual(await world.run(), new Map([[OBSERVED_CARD, { checkable: false, cause: 'claim time unreadable' }]]));
  assert.deepEqual(world.calls.hc, []);
});

test('new behaviour: observeClaims reads a claim whose first line ends with a carriage return alone as the plain claim', async () => {
  const world = observing({ claim: `Claim: ${HERE}, Codex, ${CLAIMED}\rnote` });
  assert.deepEqual(await world.run(), checked({ running: null }, CLAIMED_AT, 'no job worktree here'));
});

test('a Herdr command that runs out of time rejects as a timeout naming the command, never as an empty reply', async () => {
  const { herdrCommand, readRecord } = claimModule;
  const overrun = join(scratch, 'hc-overrun.mjs');
  writeFileSync(overrun, 'setTimeout(() => {}, 30_000);\n');
  const answering = join(scratch, 'hc-answering.mjs');
  writeFileSync(answering, 'console.log(JSON.stringify({ terminal: { id: "w1:t1" } }));\n');
  const settle = (promise) => promise.then((value) => ['resolved', JSON.stringify(value)], (error) => ['rejected', error.message]);

  const overrunning = await settle(herdrCommand(process.execPath, 200)([overrun, 'get', 'w1:t1', '--json']));
  // A blocked process fires the limit late, after the child has already answered.
  const blocked = await new Promise((resolve) => setImmediate(() => {
    const read = settle(readRecord((args) => herdrCommand(process.execPath, 100)([answering, ...args]), 'w1:t1', 'verify the delivery job', (record) => record));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    resolve(read);
  }));

  assert.deepEqual([overrunning, blocked], [
    ['rejected', `${process.execPath} ${overrun} get w1:t1 --json timed out after 200 ms`],
    ['rejected', `${process.execPath} ${answering} get w1:t1 --json timed out after 100 ms`],
  ]);
});

test('a Herdr command that answers within its limit resolves its own exit code and output', async () => {
  const standIn = join(scratch, 'hc-exit-three.mjs');
  writeFileSync(standIn, "process.stdout.write('out');\nprocess.stderr.write('err');\nprocess.exitCode = 3;\n");

  assert.deepEqual(await claimModule.herdrCommand(process.execPath, 5_000)([standIn]), { code: 3, stdout: 'out', stderr: 'err' });
});

test('a Herdr command that answers within its limit leaves no timer behind', () => {
  const answering = join(scratch, 'hc-answering-quietly.mjs');
  writeFileSync(answering, "console.log('{}');\n");
  const probe = [
    'const { herdrCommand } = await import(process.argv[1]);',
    'await herdrCommand(process.execPath, 60_000)([process.argv[2]]);',
    "console.log(process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length);",
  ].join('\n');

  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe, `file://${toolkit.script('lib/board-claim.mjs')}`, answering], { encoding: 'utf8' });

  assert.equal(run.stdout.trim(), '0', run.stderr);
});
