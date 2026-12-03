// runtimes.test.mjs — which runtime each shared path belongs to, and how the settings file names the runtimes present.
// The path table, the pinned seven and the pinned six are written out by hand; the live-manifest tests read the manifest from disk.
// Run: node --test scripts/lib/runtimes.test.mjs   (or `npm run test:scripts`)
// Price tag: sixteen temporary folders, and four reads of the manifest, and one parse of every installed shared module the Herdr add-on does not own.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EFFORT_LEVELS, installs, isGreptilePath, isHerdrPath, leftOutCause, needNotResolveCause, presentRuntimes, readJobChoice, readRuntimes, readSettingsHeader, RUNTIMES, runtimeOf, SEATS, SETTINGS_PATH, sweepOmits, sweepOn, treeSettings } from './runtimes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const RECOVERY = 'if a newer copy of the shared workflow admits this, undo the edit, apply the release update that installs that copy, then make the edit again';
const KEY_LIST = 'version, runtimes, seats, planApproval, greptile, herdr, docSweep, workflowGuides, docsSite, crossFamilyReview, waitForOwner, coordinator, externalReviewUnavailable and supplementalReviewer';

const header = (extra) => readSettingsHeader(JSON.stringify({ version: 1, ...extra }), 'settings.json');
// Both runtimes, both add-ons and the docs site on and the sweep off: a tree with these settings leaves out the sweep's files and no other.
const SWEEP_ALONE_OFF = header({ greptile: true, herdr: true, docSweep: false, docsSite: 'online' });

// A scratch tree holding the settings file `text`, or none where it is undefined.
function tree(t, text) {
  const root = mkdtempSync(join(tmpdir(), 'runtimes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (text !== undefined) {
    mkdirSync(join(root, '.agents'));
    writeFileSync(join(root, SETTINGS_PATH), text);
  }
  return root;
}

test('the runtimes and their seat folders are fixed', () => {
  assert.deepEqual(RUNTIMES, ['claude', 'codex']);
  assert.deepEqual(SEATS, {
    claude: { directory: '.claude/agents', extension: '.md' },
    codex: { directory: '.codex/agents', extension: '.toml' },
  });
  assert.ok([RUNTIMES, SEATS, SEATS.claude, SEATS.codex].every(Object.isFrozen), 'a constant that can be edited is not one');
  assert.equal(SETTINGS_PATH, '.agents/factory-settings.json');
});

test('a path belongs to the runtime whose folder or file it is, and to every install otherwise', () => {
  /** @type {[string, string | null][]} */
  const table = [
    ['.claude/agents/builder.md', 'claude'],
    ['.claude/hooks/block-unsafe-git.mjs', 'claude'],
    ['.claude/settings.json', 'claude'],
    ['.claude/skills/resume/SKILL.md', 'claude'],
    ['CLAUDE.md', 'claude'],
    ['scripts/lib/test-output-filter.mjs', 'claude'],
    ['scripts/lib/test-output-filter.test.mjs', 'claude'],
    ['.codex/agents/builder.toml', 'codex'],
    ['.codex/hooks.json', 'codex'],
    ['.codex/hooks/verify-green.mjs', 'codex'],
    ['scripts/lib/codex-hook-adapters.mjs', 'codex'],
    ['scripts/lib/codex-hook-adapters.test.mjs', 'codex'],
    ['scripts/lib/codex-hooks-windows.test.mjs', 'codex'],
    ['AGENTS.md', null],
    ['.agents/skills/resume/SKILL.md', null],
    ['.agents/templates/builder-handoff.md', null],
    ['.agents/upstream/example/LICENSE', null],
    ['.githooks/pre-commit', null],
    ['.github/workflows/sweep-scope.yml', null],
    ['.greptile/config.json', null],
    ['docs/README.md', null],
    ['scripts/factory-sync.mjs', null],
    ['scripts/lib/handoff-check.mjs', null],
    ['scripts/lib/factory-sync.mjs', null],
    // The comparison is exact: a look-alike is not the runtime's.
    ['.claude', null],
    ['.claudex/agents/builder.md', null],
    ['docs/CLAUDE.md', null],
    ['CLAUDE.md.bak', null],
    ['.codexx/hooks.json', null],
    ['scripts/lib/test-output-filter.mjs.bak', null],
    ['scripts/lib/codex-hook-adapters.mjs2', null],
  ];
  for (const [path, runtime] of table) assert.equal(runtimeOf(path), runtime, path);
});

test('a path installs when it belongs to no runtime or to a runtime that is present', () => {
  const claudePath = '.claude/settings.json';
  const codexPath = '.codex/hooks.json';
  assert.equal(installs(['claude'], claudePath), true);
  assert.equal(installs(['claude'], codexPath), false);
  assert.equal(installs(['codex'], codexPath), true);
  assert.equal(installs(['codex'], claudePath), false);
  assert.equal(installs(['claude', 'codex'], claudePath), true);
  assert.equal(installs(['claude', 'codex'], codexPath), true);
  for (const present of [['claude'], ['codex'], ['claude', 'codex']]) assert.equal(installs(present, 'AGENTS.md'), true);
});

test('runtimes: no key means both, a list is kept in runtime order, and anything else is refused by name', () => {
  assert.deepEqual(readRuntimes(undefined, 'settings.json'), ['claude', 'codex']);
  assert.deepEqual(readRuntimes(['codex', 'claude'], 'settings.json'), ['claude', 'codex']);
  assert.deepEqual(readRuntimes(['codex'], 'settings.json'), ['codex']);
  const refusal = (found) => `settings.json: runtimes: must be a non-empty array naming claude, codex or both, each once; found ${found}`;
  for (const [value, found] of [['claude', '"claude"'], [[], '[]'], [['gemini'], '["gemini"]'], [['claude', 'claude'], '["claude","claude"]'], [null, 'null'], [{}, '{}']]) {
    assert.throws(() => readRuntimes(value, 'settings.json'), { message: refusal(found) });
  }
});

test('the settings file names the runtimes present: no file means both, and an unreadable one is refused by name', (t) => {
  assert.deepEqual(presentRuntimes(tree(t, undefined)), ['claude', 'codex']);
  assert.deepEqual(presentRuntimes(tree(t, '{"version":1,"runtimes":["codex"],"seats":{}}')), ['codex']);
  const refused = [
    ['{', 'is not valid JSON'],
    ['null', 'file: must hold one JSON object; found null'],
    ['[]', 'file: must hold one JSON object; found []'],
    ['{"runtimes":["claude"]}', `version: is unsupported by this copy of the shared workflow (only 1); found undefined; ${RECOVERY}`],
    ['{"version":2,"runtimes":["claude"],"seats":{}}', `version: is unsupported by this copy of the shared workflow (only 1); found 2; ${RECOVERY}`],
    ['{"version":1,"runtimes":["claude"],"seats":{},"extra":1}', `file: holds a key besides ${KEY_LIST}; found "extra"; ${RECOVERY}`],
  ];
  for (const [text, message] of refused) {
    assert.throws(() => presentRuntimes(tree(t, text)), { message: `.agents/factory-settings.json: ${message}` }, text);
  }
});

test('planApproval: true or false is admitted, no key is valid, and any other value or top-level key is still refused by name', () => {
  for (const extra of [{}, { planApproval: true }, { planApproval: false }]) {
    assert.deepEqual(header(extra).runtimes, ['claude', 'codex'], JSON.stringify(extra));
  }
  assert.deepEqual(header({ planApproval: true, runtimes: ['codex'] }).runtimes, ['codex']);
  for (const [value, found] of [['true', '"true"'], [1, '1'], [0, '0'], [null, 'null'], [[], '[]'], [{}, '{}']]) {
    assert.throws(() => header({ planApproval: value }), { message: `settings.json: planApproval: must be true or false; found ${found}` });
  }
  for (const key of ['PlanApproval', 'plan_approval', 'planApprovals']) {
    assert.throws(() => header({ [key]: true }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }
});

test('greptile: true or false is admitted, no key is valid, and any other value or top-level key is still refused by name', () => {
  for (const extra of [{}, { greptile: true }, { greptile: false }]) {
    assert.deepEqual(header(extra).runtimes, ['claude', 'codex'], JSON.stringify(extra));
  }
  assert.deepEqual(header({ greptile: true, runtimes: ['codex'] }).runtimes, ['codex']);
  for (const [value, found] of [['true', '"true"'], [1, '1'], [0, '0'], [null, 'null'], [[], '[]'], [{}, '{}']]) {
    assert.throws(() => header({ greptile: value }), { message: `settings.json: greptile: must be true or false; found ${found}` });
  }
  for (const key of ['Greptile', 'greptile_review', 'greptiles']) {
    assert.throws(() => header({ [key]: true }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }
});

test('herdr: true or false is admitted, no key means off, and any other value or top-level key is still refused by name', (t) => {
  for (const extra of [{}, { herdr: true }, { herdr: false }]) {
    assert.deepEqual(header(extra).runtimes, ['claude', 'codex'], JSON.stringify(extra));
  }
  assert.deepEqual(header({ herdr: true, runtimes: ['codex'] }).runtimes, ['codex']);
  assert.equal(header({ herdr: true }).herdr, true);
  assert.equal(header({ herdr: false }).herdr, false);
  assert.equal(header({}).herdr, false);
  for (const [value, found] of [['true', '"true"'], [1, '1'], [0, '0'], [null, 'null'], [[], '[]'], [{}, '{}']]) {
    assert.throws(() => header({ herdr: value }), { message: `settings.json: herdr: must be true or false; found ${found}` });
  }
  for (const key of ['Herdr', 'herdr_setup', 'herdrs']) {
    assert.throws(() => header({ [key]: true }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }

  assert.equal(treeSettings(tree(t, undefined)).herdr, false, 'no settings file');
  assert.equal(treeSettings(tree(t, '{"version":1,"seats":{}}')).herdr, false, 'no key');
  assert.equal(treeSettings(tree(t, '{"version":1,"seats":{},"herdr":false}')).herdr, false);
  assert.equal(treeSettings(tree(t, '{"version":1,"seats":{},"herdr":true}')).herdr, true);
});

test('docSweep: true or false is admitted, no key means on, and any other value or top-level key is still refused by name', () => {
  assert.equal(header({}).docSweep, true);
  assert.equal(header({ docSweep: true }).docSweep, true);
  assert.equal(header({ docSweep: false }).docSweep, false);
  assert.deepEqual(header({ docSweep: false, runtimes: ['codex'] }).runtimes, ['codex']);
  for (const [value, found] of [['false', '"false"'], [1, '1'], [0, '0'], [null, 'null'], [[], '[]'], [{}, '{}']]) {
    assert.throws(() => header({ docSweep: value }), { message: `settings.json: docSweep: must be true or false; found ${found}` });
  }
  for (const key of ['DocSweep', 'doc_sweep', 'docsweep', 'sweep']) {
    assert.throws(() => header({ [key]: true }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }
});

test('docsSite: off, local or online is admitted, no key means off, and any other value is still refused by name', () => {
  for (const level of ['off', 'local', 'online']) assert.equal(header({ docsSite: level }).docsSite, level);
  assert.equal(header({}).docsSite, 'off');
  assert.equal(readSettingsHeader(undefined, 'settings.json').docsSite, 'off', 'no settings file');
  assert.deepEqual(header({ docsSite: 'online', runtimes: ['codex'] }).runtimes, ['codex']);
  for (const [value, found] of [[true, 'true'], [false, 'false'], ['true', '"true"'], ['on', '"on"'], ['Local', '"Local"'], ['', '""'], [1, '1'], [null, 'null'], [[], '[]'], [{}, '{}']]) {
    assert.throws(() => header({ docsSite: value }), { message: `settings.json: docsSite: must be off, local or online; found ${found}` });
  }
  for (const key of ['DocsSite', 'docs_site', 'docssite', 'docSite']) {
    assert.throws(() => header({ [key]: 'local' }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }
});

test('ANTI-REGRESSION: crossFamilyReview is admitted only as true where both runtimes run, and any other value, a file naming one runtime and a near spelling are still refused by name', () => {
  assert.equal(header({}).crossFamilyReview, false);
  assert.equal(header({ crossFamilyReview: true }).crossFamilyReview, true);
  assert.equal(header({ crossFamilyReview: true, runtimes: ['claude', 'codex'] }).crossFamilyReview, true);
  for (const [value, found] of [[false, 'false'], ['true', '"true"'], [1, '1'], [null, 'null'], [[], '[]'], [{}, '{}']]) {
    assert.throws(() => header({ crossFamilyReview: value }), { message: `settings.json: crossFamilyReview: must be true, or left out to record no authorization; found ${found}` });
  }
  for (const runtimes of [['codex'], ['claude']]) {
    assert.throws(() => header({ crossFamilyReview: true, runtimes }), { message: 'settings.json: crossFamilyReview: is refused where runtimes names one runtime; found true' });
  }
  for (const key of ['CrossFamilyReview', 'cross_family_review', 'crossFamilyReviews']) {
    assert.throws(() => header({ [key]: true }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }
});

test('ANTI-REGRESSION: a settings file that still holds productManager is told the run is retired and to remove the line, and a near spelling is still refused by name', () => {
  for (const value of [true, false, 'true']) {
    assert.throws(() => header({ productManager: value }), { message: 'settings.json: productManager is retired with the product manager run: remove it; a pre-approved run builds from Ready' }, String(value));
  }
  for (const key of ['ProductManager', 'product_manager', 'productManagers', 'productmanager']) {
    assert.throws(() => header({ [key]: true }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }
});

test('ANTI-REGRESSION: waitForOwner is admitted as always, on-screen or when-needed whichever runtimes run, no file or no key means always, and any other value, a retired value, a near spelling or the retired preApprovedRun is refused by name', () => {
  for (const extra of [{ waitForOwner: 'always' }, { waitForOwner: 'on-screen' }, { waitForOwner: 'when-needed' }, {}]) {
    assert.deepEqual(header(extra).runtimes, ['claude', 'codex'], JSON.stringify(extra));
  }
  assert.deepEqual(header({ waitForOwner: 'when-needed', runtimes: ['claude'] }).runtimes, ['claude']);
  assert.deepEqual(header({ waitForOwner: 'when-needed', runtimes: ['codex'] }).runtimes, ['codex']);
  assert.equal(header({ waitForOwner: 'always' }).waitForOwner, 'always');
  assert.equal(header({ waitForOwner: 'on-screen' }).waitForOwner, 'on-screen');
  assert.equal(header({ waitForOwner: 'when-needed' }).waitForOwner, 'when-needed');
  assert.equal(header({}).waitForOwner, 'always');
  assert.equal(readSettingsHeader(undefined, 'settings.json').waitForOwner, 'always');
  for (const [value, found] of [['everything', '"everything"'], ['only-when-i-say', '"only-when-i-say"'], ['true', '"true"'], [true, 'true'], [false, 'false'], ['Always', '"Always"'], ['when needed', '"when needed"'], ['anything-with-a-screen', '"anything-with-a-screen"'], ['', '""'], [1, '1'], [null, 'null'], [[], '[]'], [{}, '{}']]) {
    assert.throws(() => header({ waitForOwner: value }), { message: `settings.json: waitForOwner: must be always or on-screen or when-needed; found ${found}` });
  }
  for (const key of ['WaitForOwner', 'wait_for_owner', 'waitForOwners', 'waitforowner']) {
    assert.throws(() => header({ [key]: 'always' }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }
  for (const retired of [true, false, 'always']) {
    assert.throws(() => header({ preApprovedRun: retired }), { message: 'settings.json: preApprovedRun is retired: remove it; waitForOwner sets when finished work waits for you' }, String(retired));
    assert.throws(() => header({ preApprovedRun: retired, waitForOwner: 'when-needed' }), { message: 'settings.json: preApprovedRun is retired: remove it; waitForOwner sets when finished work waits for you' }, String(retired));
  }
});

test('the settings keys are exactly the keys the settings reader admits', async () => {
  const { SETTINGS_KEYS } = await import('./runtimes.mjs');
  assert.deepEqual(SETTINGS_KEYS, ['version', 'runtimes', 'seats', 'planApproval', 'greptile', 'herdr', 'docSweep', 'workflowGuides', 'docsSite', 'crossFamilyReview', 'waitForOwner', 'coordinator', 'externalReviewUnavailable', 'supplementalReviewer']);
  assert.equal(Object.isFrozen(SETTINGS_KEYS), true);
  const valid = { version: 1, runtimes: ['claude', 'codex'], seats: {}, planApproval: true, greptile: true, herdr: true, docSweep: true, workflowGuides: false, docsSite: 'local', crossFamilyReview: true, waitForOwner: 'always', coordinator: { model: 'opus', effort: 'medium' }, externalReviewUnavailable: '2026-12-01', supplementalReviewer: { runtime: 'antigravity', model: 'gemini-4-neon-high' } };
  for (const key of SETTINGS_KEYS) {
    assert.doesNotThrow(() => readSettingsHeader(JSON.stringify({ version: 1, [key]: valid[key] }), 'settings.json'), key);
  }
  assert.throws(() => header({ workflowGuides: 'false' }), { message: 'settings.json: workflowGuides: must be true or false; found "false"' });
  assert.throws(() => header({ waitForOwners: true }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "waitForOwners"; ${RECOVERY}` });
});

test('coordinator settings default to opus at medium and refuse any other shape', () => {
  const coordinatorRule = (place, cause, found) => ({ message: `settings.json: ${place}: ${cause}; found ${found}` });
  assert.deepEqual(EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(header({}).coordinator, { runtime: 'claude', model: 'opus', effort: 'medium' });
  assert.deepEqual(header({ coordinator: {} }).coordinator, { runtime: 'claude', model: 'opus', effort: 'medium' });
  assert.deepEqual(header({ coordinator: { model: 'sonnet' } }).coordinator, { runtime: 'claude', model: 'sonnet', effort: 'medium' });
  assert.deepEqual(header({ coordinator: { effort: 'xhigh' } }).coordinator, { runtime: 'claude', model: 'opus', effort: 'xhigh' });
  assert.deepEqual(readSettingsHeader(undefined, 'settings.json').coordinator, { runtime: 'claude', model: 'opus', effort: 'medium' });
  for (const effort of EFFORT_LEVELS) assert.equal(header({ coordinator: { effort } }).coordinator.effort, effort);
  for (const value of [true, 'opus', ['opus'], null, 1]) {
    assert.throws(() => header({ coordinator: value }), coordinatorRule('coordinator', 'must be an object with optional runtime, model and effort', JSON.stringify(value)));
  }
  assert.throws(() => header({ coordinator: { modle: 'opus' } }), coordinatorRule('coordinator', 'holds a key besides runtime, model and effort', '"modle"'));
  for (const model of ['', '-opus', 'opus 4', 'a/b', 7, null]) {
    assert.throws(() => header({ coordinator: { model } }), /^Error: settings\.json: coordinator\.model: must be a model name/);
  }
  for (const effort of ['', 'Medium', 'huge', 3, null]) {
    assert.throws(() => header({ coordinator: { effort } }), coordinatorRule('coordinator.effort', 'must be low, medium, high, xhigh, max', JSON.stringify(effort)));
  }
});

test('929 validates the coordinator runtime setting', () => {
  assert.deepEqual(header({}).coordinator, { runtime: 'claude', model: 'opus', effort: 'medium' });
  assert.deepEqual(header({ coordinator: { model: 'sonnet', effort: 'xhigh' } }).coordinator, {
    runtime: 'claude', model: 'sonnet', effort: 'xhigh',
  });
  assert.deepEqual(header({ coordinator: { runtime: 'codex' } }).coordinator, {
    runtime: 'codex', model: 'opus', effort: 'medium',
  });
  assert.throws(() => header({ coordinator: { runtime: 'unknown' } }), /^Error: settings\.json: coordinator\.runtime:/);
});

test('1211 an Antigravity coordinator setting validates with gemini-4-neon-high at medium by default and keeps a named model and effort', () => {
  assert.deepEqual(header({ coordinator: { runtime: 'antigravity' } }).coordinator, {
    runtime: 'antigravity', model: 'gemini-4-neon-high', effort: 'medium',
  });
  assert.deepEqual(
    header({ coordinator: { runtime: 'antigravity', model: 'gemini-4-neon-low', effort: 'high' } }).coordinator,
    { runtime: 'antigravity', model: 'gemini-4-neon-low', effort: 'high' },
  );
});

test('a path belongs to the Greptile add-on only under its skill folders and its configuration folder, and the add-on is on only where the settings file holds true', (t) => {
  /** @type {[string, boolean][]} */
  const table = [
    ['.agents/skills/greptile/SKILL.md', true],
    ['.agents/skills/greptile/references/billing.md', true],
    ['.claude/skills/greptile/SKILL.md', true],
    ['.greptile/config.json', true],
    ['.greptile/rules.md', true],
    // The comparison is exact: a look-alike is not the add-on's.
    ['.greptile', false],
    ['.greptilex/config.json', false],
    ['.Greptile/config.json', false],
    ['docs/.greptile/config.json', false],
    ['.agents/skills/greptile', false],
    ['.agents/skills/greptile-extra/SKILL.md', false],
    ['.agents/skills/Greptile/SKILL.md', false],
    ['.codex/skills/greptile/SKILL.md', false],
    ['.agents/skills/resume/SKILL.md', false],
    ['.claude/skills/resume/SKILL.md', false],
    ['AGENTS.md', false],
  ];
  for (const [path, addOn] of table) assert.equal(isGreptilePath(path), addOn, path);

  assert.equal(header({ greptile: true }).greptile, true);
  assert.equal(header({ greptile: false }).greptile, false);
  assert.equal(header({}).greptile, false);

  assert.equal(treeSettings(tree(t, undefined)).greptile, false, 'no settings file');
  assert.equal(treeSettings(tree(t, '{"version":1,"seats":{}}')).greptile, false, 'no key');
  assert.equal(treeSettings(tree(t, '{"version":1,"seats":{},"greptile":false}')).greptile, false);
  assert.equal(treeSettings(tree(t, '{"version":1,"seats":{},"greptile":true}')).greptile, true);
});

test('a path belongs to the documentation sweep only where it is one of the six pinned or the documentation standard, the sweep is on unless the settings file holds false, and a tree leaves out the sweep files, the standard and manuals only where it is off', (t) => {
  const sweepFiles = [
    '.github/workflows/sweep-scope.yml',
    'scripts/lib/sweep-scope-corpus.mjs',
    'scripts/lib/sweep-scope-evaluate.mjs',
    'scripts/lib/sweep-scope.mjs',
    'scripts/lib/sweep-scope.test.mjs',
    'scripts/sweep-scope-check.mjs',
    'docs/DOCUMENTATION-STANDARD.md',
  ];
  const manuals = ['docs/DOC-SWEEP.md', 'docs/SWEEP-TRIAGE.md'];
  // The comparison is exact: a look-alike is not the sweep's, and no near miss is a path this repository tracks.
  const nearMisses = [
    'scripts/lib/sweep-scope-extra.mjs',
    'scripts/sweep-scope.mjs',
    '.github/workflows/sweep-scope.yaml',
    'scripts/lib/sweep-scope.mjs.bak',
  ];
  for (const path of sweepFiles) assert.equal(leftOutCause(SWEEP_ALONE_OFF, path) !== null, true, path);
  for (const path of [...nearMisses, ...manuals, 'AGENTS.md']) assert.equal(leftOutCause(SWEEP_ALONE_OFF, path) !== null, false, path);
  assert.equal(sweepOn(tree(t, undefined)), true, 'no settings file');
  assert.equal(sweepOn(tree(t, '{"version":1,"seats":{}}')), true, 'no key');
  assert.equal(sweepOn(tree(t, '{"version":1,"seats":{},"docSweep":true}')), true);
  assert.equal(sweepOn(tree(t, '{"version":1,"seats":{},"docSweep":false}')), false);

  for (const path of [...sweepFiles, ...manuals]) {
    assert.equal(sweepOmits(true, path), false, `on: ${path}`);
    assert.equal(sweepOmits(false, path), true, `off: ${path}`);
  }
  for (const path of [...nearMisses, 'AGENTS.md']) {
    assert.equal(sweepOmits(true, path), false, `on: ${path}`);
    assert.equal(sweepOmits(false, path), false, `off: ${path}`);
  }
});

test('a path belongs to the docs site under its folder and its build workflow, a tree holds the site only where docsSite is local or online and the workflow only where it is online, and no value means off', () => {
  const siteOff = 'the settings file does not turn the docs site on';
  const notOnline = 'the settings file does not turn the docs site online';
  const workflow = '.github/workflows/docs-site-build.yml';
  const siteFiles = ['docs-site/build.mjs', 'docs-site/open.mjs', 'docs-site/package-lock.json', 'docs-site/src/theme/Footer/index.js'];
  // The comparison is exact: a look-alike is not the docs site's.
  const nearMisses = [
    'docs-site',
    'docs-sitex/build.mjs',
    'Docs-site/build.mjs',
    'docs/site/build.mjs',
    'site/build.mjs',
    'scripts/docs-site/build.mjs',
    '.github/workflows/docs-site-build.yaml',
    '.github/workflows/docs-deploy.yml',
    '.github/workflows/sweep-scope.yml',
  ];
  // Every other setting on, so the docs site is the only cause a row can give.
  const everythingElseOn = { runtimes: ['claude', 'codex'], greptile: true, herdr: true, docSweep: true };
  /** @type {[string, { runtimes: readonly string[], greptile: boolean, herdr: boolean, docSweep: boolean }, string | null, string | null][]} */
  const levels = [
    ['no docsSite value', everythingElseOn, siteOff, siteOff],
    ['no docsSite key', header({ greptile: true, herdr: true }), siteOff, siteOff],
    ['off', header({ greptile: true, herdr: true, docsSite: 'off' }), siteOff, siteOff],
    ['local', header({ greptile: true, herdr: true, docsSite: 'local' }), null, notOnline],
    ['online', header({ greptile: true, herdr: true, docsSite: 'online' }), null, null],
  ];
  for (const [name, settings, site, published] of levels) {
    for (const path of siteFiles) assert.equal(leftOutCause(settings, path), site, `${name}: ${path}`);
    assert.equal(leftOutCause(settings, workflow), published, `${name}: ${workflow}`);
    for (const path of nearMisses) assert.equal(leftOutCause(settings, path), null, `${name}: ${path}`);
  }
});

test('ANTI-REGRESSION: a path a tree must hold nothing at and a path a reference need not resolve to are two answers, and neither stands in for the other', () => {
  const noCodex = 'the settings file names no codex runtime';
  const noClaude = 'the settings file names no claude runtime';
  const addOnOff = 'the settings file does not turn the Greptile add-on on';
  const herdrOff = 'the settings file does not turn the Herdr add-on on';
  const herdrSkill = '.agents/skills/herdr-setup/SKILL.md';
  const herdrSkillCopy = '.claude/skills/herdr-setup/SKILL.md';
  const sweepOff = 'the settings file turns the documentation sweep off';
  const everythingOn = { greptile: true, docSweep: true };
  // [settings, path, why the tree must hold nothing there, why a reference to it need not resolve]
  const table = [
    [{ greptile: false }, '.greptile/config.json', addOnOff, null],
    [{}, '.agents/skills/greptile/SKILL.md', addOnOff, null],
    [{}, herdrSkill, herdrOff, null],
    [{}, herdrSkillCopy, herdrOff, null],
    [{ herdr: false }, herdrSkill, herdrOff, null],
    [{ herdr: false }, herdrSkillCopy, herdrOff, null],
    [{ herdr: true }, herdrSkill, null, null],
    [{ herdr: true }, herdrSkillCopy, null, null],
    [{ herdr: false }, '.agents/skills/herdr-setup', null, null],
    [{ herdr: false }, '.agents/skills/herdr-setup-extra/SKILL.md', null, null],
    [{ herdr: false }, '.agents/skills/Herdr-setup/SKILL.md', null, null],
    [{ herdr: false }, '.codex/skills/herdr-setup/SKILL.md', null, null],
    [{ docSweep: false }, 'docs/DOC-SWEEP.md', null, sweepOff],
    [{ docSweep: false }, 'docs/SWEEP-TRIAGE.md', null, sweepOff],
    [{ docSweep: false }, 'scripts/sweep-scope-check.mjs', sweepOff, sweepOff],
    [{ runtimes: ['claude'] }, '.codex/hooks.json', noCodex, noCodex],
    [{ runtimes: ['codex'] }, 'CLAUDE.md', noClaude, noClaude],
    [{}, 'AGENTS.md', null, null],
    [{ runtimes: ['codex'], docSweep: false }, 'docs/README.md', null, null],
    [everythingOn, '.greptile/config.json', null, null],
    [everythingOn, 'docs/DOC-SWEEP.md', null, null],
    [everythingOn, 'scripts/sweep-scope-check.mjs', null, null],
    [everythingOn, '.codex/hooks.json', null, null],
    [everythingOn, 'CLAUDE.md', null, null],
    // The runtime comes first: an add-on file of a runtime that is not named is left out for the runtime.
    [{ runtimes: ['codex'] }, '.claude/skills/greptile/SKILL.md', noClaude, noClaude],
    [{ herdr: true, runtimes: ['codex'] }, herdrSkillCopy, noClaude, noClaude],
  ];
  for (const [extra, path, leftOut, needNotResolve] of table) {
    const settings = header(extra);
    const row = `${JSON.stringify(extra)} ${path}`;
    assert.equal(leftOutCause(settings, path), leftOut, `must hold nothing: ${row}`);
    assert.equal(needNotResolveCause(settings, path), needNotResolve, `need not resolve: ${row}`);
  }
});

// The queue panel's paths are written out here, so the list is the plan's, not the module's.
test('the Herdr add-on owns the queue panel files', () => {
  const queue = [
    '.agents/herdr/fabraik-queue/main.js',
    '.agents/herdr/fabraik-queue/mod.json',
    '.agents/herdr/fabraik-queue/queue.mjs',
    'scripts/owner-queue.mjs',
    'scripts/lib/owner-queue.mjs',
    'scripts/lib/owner-queue.test.mjs',
    'scripts/lib/herdr-queue.test.mjs',
    'scripts/coordinator.mjs',
    'scripts/lib/coordinator.mjs',
    'scripts/lib/coordinator.test.mjs',
    'scripts/lib/delivery-lane-contract.test.mjs',
    'scripts/lib/cap-lock.mjs',
    'scripts/local-retro.mjs',
    'scripts/lib/local-retro.mjs',
    'scripts/lib/local-retro.test.mjs',
  ];
  const herdrOff = 'the settings file does not turn the Herdr add-on on';
  for (const path of queue) {
    assert.equal(leftOutCause(header({ herdr: false }), path), herdrOff, `off: ${path}`);
    assert.equal(leftOutCause(header({ herdr: true }), path), null, `on: ${path}`);
  }
  const entries = JSON.parse(readFileSync(join(ROOT, '.agents/factory-manifest.json'), 'utf8')).entries;
  for (const path of ['scripts/lead.mjs', 'scripts/lib/lead.test.mjs']) {
    assert.equal(leftOutCause(header({ herdr: false }), path), herdrOff, `historical omission: ${path}`);
    assert.ok(!entries.some((entry) => entry.path === path), `retired from the current manifest: ${path}`);
  }
  assert.equal(leftOutCause(header({ herdr: false }), 'scripts/lib/board-read.mjs'), null, 'board.mjs needs the board reader in every tree');
  const codexDelivery = '.agents/herdr/fabraik-codex-delivery.mjs';
  assert.ok(!entries.some((entry) => entry.path === codexDelivery), `retired from the current manifest: ${codexDelivery}`);
});

// The manifest is read from disk and the five scripts are written out here, so neither is judged through runtimeOf.
test("every shared path under a runtime's folder belongs to that runtime, and the scripts tied to a runtime are exactly the pinned five", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, '.agents/factory-manifest.json'), 'utf8'));
  const entries = manifest.entries;
  const pinned = [
    'scripts/lib/codex-hook-adapters.mjs',
    'scripts/lib/codex-hook-adapters.test.mjs',
    'scripts/lib/codex-hooks-windows.test.mjs',
    'scripts/lib/test-output-filter.mjs',
    'scripts/lib/test-output-filter.test.mjs',
  ];

  for (const { path } of entries) {
    if (path.startsWith('.claude/') || path === 'CLAUDE.md') assert.equal(runtimeOf(path), 'claude', path);
    if (path.startsWith('.codex/')) assert.equal(runtimeOf(path), 'codex', path);
  }
  const scriptsTied = entries.map((entry) => entry.path).filter((path) => path.startsWith('scripts/') && runtimeOf(path) !== null);
  assert.deepEqual(scriptsTied.sort(), pinned);
  assert.deepEqual(
    entries.filter((entry) => 'region' in entry).map((entry) => [entry.path, runtimeOf(entry.path)]),
    [['AGENTS.md', null]],
    'a region entry holds text for every install',
  );
});

// The manifest is read from disk and the six paths are written out here, so neither comes from the module under test.
test('the shared paths of the documentation sweep are exactly the pinned six and the documentation standard', () => {
  const entries = JSON.parse(readFileSync(join(ROOT, '.agents/factory-manifest.json'), 'utf8')).entries;
  const pinned = [
    '.github/workflows/sweep-scope.yml',
    'scripts/lib/sweep-scope-corpus.mjs',
    'scripts/lib/sweep-scope-evaluate.mjs',
    'scripts/lib/sweep-scope.mjs',
    'scripts/lib/sweep-scope.test.mjs',
    'scripts/sweep-scope-check.mjs',
  ];
  assert.deepEqual(entries.map((entry) => entry.path).filter((path) => path.includes('sweep-scope')).sort(), pinned);
  for (const { path } of entries) assert.equal(leftOutCause(SWEEP_ALONE_OFF, path) !== null, [...pinned, 'docs/DOCUMENTATION-STANDARD.md'].includes(path), path);
  for (const path of pinned) {
    assert.equal(runtimeOf(path), null, path);
    assert.equal(isGreptilePath(path), false, path);
  }
});

// The scan reads only the manifest entries this tree installs: the manifest lists every release file, so an entry the
// settings leave out is not on disk here and is skipped. A shared file that imports a Herdr add-on file is found without
// trusting the importer's own account, and the Herdr set is the install rule.
test('ANTI-REGRESSION: no shared file every install receives imports a Herdr add-on file', async (t) => {
  // The parser is a development package, which an installed copy may lack: there this check skips and the rest still runs.
  let espree;
  try {
    espree = await import('espree');
  } catch {
    t.skip('espree is not installed, so the source structure check cannot run here');
    return;
  }
  const entries = JSON.parse(readFileSync(join(ROOT, '.agents/factory-manifest.json'), 'utf8')).entries;
  const settings = treeSettings(ROOT);
  const violations = [];
  for (const { path } of entries) {
    if (!path.endsWith('.mjs') || isHerdrPath(path) || leftOutCause(settings, path) !== null) continue;
    const tree = espree.parse(readFileSync(join(ROOT, path), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
    const sources = tree.body.filter((node) => ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source).map((node) => node.source.value);
    for (const spec of sources.filter((value) => value.startsWith('./') || value.startsWith('../'))) {
      const resolved = posix.join(posix.dirname(path), spec);
      if (isHerdrPath(resolved)) violations.push(`${path} imports ${resolved}`);
    }
  }
  assert.deepEqual(violations, []);
});

test('ANTI-REGRESSION: externalReviewUnavailable admits true or a real calendar date and refuses any other value, and near-miss keys stay refused', () => {
  assert.doesNotThrow(() => header({}));
  for (const value of [true, '2026-12-01', '2028-02-29']) {
    assert.doesNotThrow(() => header({ externalReviewUnavailable: value }), JSON.stringify(value));
  }
  for (const value of [false, 'true', '2026-13-01', '2026-00-10', '2026-02-30', '2027-02-29', '2026-12-1', '1 Dec 2026', 20261201, null, {}, []]) {
    assert.throws(() => header({ externalReviewUnavailable: value }), { message: `settings.json: externalReviewUnavailable: must be true or a re-check date written YYYY-MM-DD; found ${JSON.stringify(value)}` });
  }
  for (const key of ['externalReviewunavailable', 'externalReviewUnavailableUntil']) {
    assert.throws(() => header({ [key]: true }), { message: `settings.json: file: holds a key besides ${KEY_LIST}; found "${key}"; ${RECOVERY}` });
  }
});

// new behaviour
test('1159 readJobChoice names the runtime of a Claude Code or Codex model and refuses others', () => {
  const known = 'opus, sonnet, haiku, fable, gpt-6-astra, gpt-6-sol, gpt-6.1-sol, gpt-6.1-terra, gpt-6-luna, gpt-6.2-sol, gpt-6.2-astra';
  for (const model of ['opus', 'sonnet', 'haiku', 'fable']) {
    assert.deepEqual(readJobChoice(model, 'high'), { model, effort: 'high', runtime: 'claude' });
  }
  for (const model of ['gpt-6-astra', 'gpt-6-sol', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-astra']) {
    assert.deepEqual(readJobChoice(model, 'high'), { model, effort: 'high', runtime: 'codex' });
  }
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
    assert.deepEqual(readJobChoice('opus', effort), { model: 'opus', effort, runtime: 'claude' });
    assert.deepEqual(readJobChoice('gpt-6.1-terra', effort), { model: 'gpt-6.1-terra', effort, runtime: 'codex' });
  }
  assert.throws(() => readJobChoice('opsu', 'low'), { message: `unknown model opsu (known: ${known})` });
  assert.throws(() => readJobChoice('claude-opus-4-1', 'low'), { message: `unknown model claude-opus-4-1 (known: ${known})` });
  assert.throws(() => readJobChoice('fable', 'extreme'), { message: 'unknown effort extreme (known: low, medium, high, xhigh, max)' });
});

test('1202 supplementalReviewer is opt-in, defaults to gemini-4-neon-high for antigravity, and refuses invalid shapes', () => {
  assert.equal(header({}).supplementalReviewer, null);
  assert.deepEqual(header({ supplementalReviewer: { runtime: 'antigravity' } }).supplementalReviewer, {
    runtime: 'antigravity', model: 'gemini-4-neon-high',
  });
  assert.deepEqual(header({ supplementalReviewer: { runtime: 'antigravity', model: 'gemini-4-neon-medium' } }).supplementalReviewer, {
    runtime: 'antigravity', model: 'gemini-4-neon-medium',
  });
  for (const bad of [true, 'antigravity', null, [], {}]) {
    assert.throws(() => header({ supplementalReviewer: bad }), /supplementalReviewer/);
  }
  assert.throws(() => header({ supplementalReviewer: { runtime: 'codex' } }), /supplementalReviewer\.runtime/);
  assert.throws(() => header({ supplementalReviewer: { runtime: 'antigravity', model: 'bad model!' } }), /supplementalReviewer\.model/);
  assert.throws(() => header({ supplementalReviewer: { runtime: 'antigravity', extra: 1 } }), /supplementalReviewer/);
});
