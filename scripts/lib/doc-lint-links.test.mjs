// doc-lint-links.test.mjs — mutation-proof unit tests for the dead relative
// Markdown link scan.
// Run: node --test scripts/lib/doc-lint-links.test.mjs   (or `npm run test:scripts`)
//
// Price tag: recurring cost is one extra regex pass over the
// prose files doc-lint already reads, plus this unit file inside
// `npm run test:scripts`. Removal condition: retire it with doc-lint itself,
// alongside scripts/lib/doc-lint.test.mjs.
//
// Guards the rot a backtick path-ref scan cannot see: `[text](../other.md)`
// carries no backticks, so a moved or deleted target stays silently linked.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  extractMarkdownLinks,
  resolveLinkTarget,
  checkMarkdownLinks,
} from './doc-lint-links.mjs';
import { docLintVerdict } from './doc-lint-verdict.mjs';
import { classifyDocLintPath, vendoredSkillNames } from './doc-lint.mjs';
import { leftOutCause, readSettingsHeader, treeSettings } from './runtimes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SETTINGS = treeSettings(ROOT);

test('checkMarkdownLinks: a dead relative Markdown link is reported with its file line and target', () => {
  const md = [
    'The resume workflow is documented here.',
    'See [work execution](references/work-execution.md) for the detail.',
  ].join('\n');
  const dead = checkMarkdownLinks('.claude/skills/resume/SKILL.md', md, () => false, () => null);
  assert.deepEqual(dead, [{
    target: 'references/work-execution.md',
    resolved: '.claude/skills/resume/references/work-execution.md',
    line: 2,
  }]);
});

test('extractMarkdownLinks: anchor-only and external targets are never extracted', () => {
  const md = [
    'Jump to [the delivery map](#delivery-map).',
    'Read the [CommonMark spec](https://spec.commonmark.org/).',
    'Insecure [mirror](http://example.com/x.md).',
    'Mail [the owner](mailto:owner@example.com).',
    'But [this one](docs/DESIGN.md) is a real ref.',
  ].join('\n');
  assert.deepEqual(extractMarkdownLinks(md), [{ target: 'docs/DESIGN.md', line: 5 }]);
});

test('extractMarkdownLinks: a trailing #anchor fragment is carried apart from the target and a trailing :NNN suffix is stripped', () => {
  const md = [
    'See [the delivery map](docs/AI-WORKFLOW-REFERENCE.md#delivery-map).',
    'The bug is at [board.mjs](scripts/lib/board.mjs:42).',
    'An image: ![diagram](docs/img/flow.png#fragment)',
  ].join('\n');
  assert.deepEqual(extractMarkdownLinks(md), [
    { target: 'docs/AI-WORKFLOW-REFERENCE.md', line: 1, anchor: 'delivery-map' },
    { target: 'scripts/lib/board.mjs', line: 2 },
    { target: 'docs/img/flow.png', line: 3, anchor: 'fragment' },
  ]);
});

test('extractMarkdownLinks: a reference-definition target is extracted and a dead one is reported', () => {
  const md = [
    'The [workflow][workflow] reference is defined below.',
    'See [architecture](docs/GONE.md) and [guide](GUIDE.md:42).',
    '',
    '[workflow]: references/missing.md',
    '[phone]: tel:+441234567890',
    '[archive]: ftp://example.com/old.md',
    '[bug]: docs/X.md:42',
  ].join('\n');

  // GUIDE.md:42 is the KEY guard on the dot-free scheme charset: allowing a
  // dot in the scheme would make `GUIDE.md:` read as a URI scheme and the
  // target silently vanish from the scan.
  assert.deepEqual(extractMarkdownLinks(md), [
    { target: 'docs/GONE.md', line: 2 },
    { target: 'GUIDE.md', line: 2 },
    { target: 'references/missing.md', line: 4 },
    { target: 'docs/X.md', line: 7 },
  ]);

  const dead = checkMarkdownLinks('CLAUDE.md', md, (p) => p === 'docs/X.md' || p === 'GUIDE.md', () => null);
  assert.deepEqual(dead, [
    { target: 'docs/GONE.md', resolved: 'docs/GONE.md', line: 2 },
    { target: 'references/missing.md', resolved: 'references/missing.md', line: 4 },
  ]);
});

test('extractMarkdownLinks: an angle-bracket destination is unwrapped before stripping', () => {
  const md = [
    'See [guide](<docs/guide.md>) for the detail.',
    'And [anchored](<docs/guide.md#top>).',
    '',
    '[ref]: <references/missing.md>',
  ].join('\n');

  assert.deepEqual(extractMarkdownLinks(md), [
    { target: 'docs/guide.md', line: 1 },
    { target: 'docs/guide.md', line: 2, anchor: 'top' },
    { target: 'references/missing.md', line: 4 },
  ]);

  assert.deepEqual(
    checkMarkdownLinks('CLAUDE.md', md, (p) => p === 'docs/guide.md', () => null),
    [{ target: 'references/missing.md', resolved: 'references/missing.md', line: 4 }],
  );
});

test('extractMarkdownLinks: a protocol-relative target is never extracted', () => {
  const md = [
    'A [mirror](//cdn.example.com/guide.md) is not a repo path.',
    '[cdn]: //cdn.example.com/other.md',
    'But [this one](docs/DESIGN.md) is a real ref.',
  ].join('\n');
  assert.deepEqual(extractMarkdownLinks(md), [{ target: 'docs/DESIGN.md', line: 3 }]);
});

test('extractMarkdownLinks: a target that is only a stripped fragment is skipped', () => {
  assert.deepEqual(extractMarkdownLinks('Empty after stripping: [x](#).'), []);
});

test('resolveLinkTarget: a ../ target resolves against the containing file directory, not the repo root', () => {
  assert.equal(
    resolveLinkTarget('.claude/skills/resume/SKILL.md', '../../../docs/DESIGN.md'),
    'docs/DESIGN.md',
  );
  assert.equal(resolveLinkTarget('CLAUDE.md', 'docs/DESIGN.md'), 'docs/DESIGN.md');
  assert.equal(resolveLinkTarget('docs/TOUR-A.md', './DESIGN.md'), 'docs/DESIGN.md');
});

test('checkMarkdownLinks: KEY mutation guard — a link whose resolved target exists is never flagged', () => {
  const md = 'See [architecture](../DESIGN.md) and [self](TOUR.md).';
  const dead = checkMarkdownLinks(
    'docs/archive/NOTE.md',
    md,
    (p) => p === 'docs/DESIGN.md' || p === 'docs/archive/TOUR.md',
    () => null,
  );
  assert.deepEqual(dead, []);
});

test('checkMarkdownLinks: a target that escapes the repo root is dead', () => {
  const md = 'See [outside](../../elsewhere/notes.md).';
  const dead = checkMarkdownLinks('docs/DESIGN.md', md, () => true, () => null);
  assert.deepEqual(dead, [{ target: '../../elsewhere/notes.md', resolved: null, line: 1 }]);
});

test('checkMarkdownLinks: an anchor naming no heading below the title of its Markdown target is reported', () => {
  const target = [
    '# Closeout',
    '## 4. Plan',
    "## The `resume` skill's [steps](x.md)",
    '### Same',
    '### Same',
    '## Custom heading {#my-id}',
    '~~~',
    '## Fenced',
    '~~~',
  ].join('\n');
  const source = [
    '[a](T.md#closeout)', // H1 is the page title: no anchor
    '[b](T.md#missing)', // no such heading
    '[c](T.md#4-plan)', // punctuation dropped, space becomes a hyphen: fine
    '[d](T.md#the-resume-skills-steps)', // link reduced to its text, backticks and apostrophe dropped: fine
    '[e](T.md#same)', // first repeat keeps the bare slug: fine
    '[f](T.md#same-1)', // second repeat takes -1: fine
    '[g](T.md#same-2)', // no third repeat
    '[h](T.md#my-id)', // explicit {#id}: fine
    '[i](T.md#custom-heading)', // the explicit id replaces the slug
    '[j](T.md#fenced)', // a fenced line is not a heading
    '[k](../scripts/a.mjs#L10)', // non-.md target is not anchor-checked
    '[l](GONE.md#x)', // dead link: reported dead only
    '[m](T.md#)', // empty fragment is not checked
    '[n](U.md#any)', // unreadable target (null) is skipped
  ].join('\n');
  const found = checkMarkdownLinks(
    'docs/S.md',
    source,
    (p) => p !== 'docs/GONE.md',
    (p) => (p === 'docs/T.md' ? target : p === 'docs/U.md' ? null : ''),
  );
  assert.deepEqual(found, [
    { target: 'T.md', resolved: 'docs/T.md', line: 1, anchor: 'closeout' },
    { target: 'T.md', resolved: 'docs/T.md', line: 2, anchor: 'missing' },
    { target: 'T.md', resolved: 'docs/T.md', line: 7, anchor: 'same-2' },
    { target: 'T.md', resolved: 'docs/T.md', line: 9, anchor: 'custom-heading' },
    { target: 'T.md', resolved: 'docs/T.md', line: 10, anchor: 'fenced' },
    { target: 'GONE.md', resolved: 'docs/GONE.md', line: 12 },
  ]);
});

test('repo-pass: the delivered documentation verdict has zero findings across all four blocking scans', () => {
  const files = execFileSync('git', ['ls-files'], { encoding: 'utf8', cwd: ROOT })
    .split('\n').filter(Boolean)
    .filter((rel) => fs.existsSync(path.join(ROOT, rel)));
  const vendored = vendoredSkillNames(files);
  for (const manual of ['CLAUDE.md', 'AGENTS.md'].filter((rel) => leftOutCause(SETTINGS, rel) === null)) {
    assert.equal(classifyDocLintPath(manual, vendored).pathRefs, true, `${manual} must join the path scans`);
  }
  assert.equal(classifyDocLintPath('.agents/skills/tdd/SKILL.md', vendored).pathRefs, true,
    'the known citing skill must join the path scans');
  const verdict = docLintVerdict({
    files, settings: SETTINGS, read: (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8'),
  });
  assert.deepEqual(verdict.errors, []);
});

test('documentation verdict reports a dead relative Markdown link naming file and target', () => {
  const contents = {
    'CLAUDE.md': '# Seed\n\nThe seeded operating manual.\n',
    'AGENTS.md': '# Seed\n\nThe seeded agent manual.\n',
    '.agents/skills/seed/SKILL.md': 'The seeded skill.\n',
    'docs/A.md': 'See [the sibling](B.md) for the detail.\n',
  };
  const verdict = () => docLintVerdict({
    files: Object.keys(contents), read: (rel) => contents[rel], settings: readSettingsHeader(),
  });
  assert.deepEqual(verdict(), { errors: ['docs/A.md:1 — dead Markdown link: `B.md` does not exist'], advisories: [] });
  contents['docs/B.md'] = 'The sibling document.\n';
  assert.deepEqual(verdict(), { errors: [], advisories: [] });
});

test('documentation verdict reports a broken Markdown anchor naming file, target and anchor', () => {
  const contents = { 'docs/A.md': '[x](B.md#gone)\n[y](B.md#kept)\n', 'docs/B.md': '# B\n\n## Kept\n' };
  assert.deepEqual(docLintVerdict({
    files: Object.keys(contents), read: (rel) => contents[rel], settings: readSettingsHeader(), allowEmpty: true,
  }), {
    errors: ['docs/A.md:1 — broken Markdown anchor: `B.md#gone` names no heading below the title in docs/B.md'],
    advisories: [],
  });
});

test('documentation verdict never reads an anchored link target that exists only for a left-out runtime', () => {
  const contents = {
    '.agents/factory-settings.json': '{"version":1,"runtimes":["codex"],"seats":{}}\n',
    'docs/A.md': '[x](../.claude/skills/x/SKILL.md#step)\n',
  };
  const read = (rel) => {
    assert.ok(Object.hasOwn(contents, rel), `unexpected read: ${rel}`);
    return contents[rel];
  };
  assert.deepEqual(docLintVerdict({
    files: Object.keys(contents),
    read,
    settings: readSettingsHeader(contents['.agents/factory-settings.json'], '.agents/factory-settings.json'),
    allowEmpty: true,
  }), { errors: [], advisories: [] });
});

test('checkMarkdownLinks: a fence closes only on a marker-only line and a backtick fence holds no backtick in its info string', () => {
  const target = ['~~~text', '~~~yaml', '## Inside', '~~~', '## After', '```foo``` is inline code', '## Later'].join('\n');
  const source = ['[a](T.md#inside)', '[b](T.md#after)', '[c](T.md#later)'].join('\n');
  assert.deepEqual(
    checkMarkdownLinks('docs/S.md', source, () => true, (p) => (p === 'docs/T.md' ? target : null)),
    [{ target: 'T.md', resolved: 'docs/T.md', line: 1, anchor: 'inside' }],
  );
});

test('checkMarkdownLinks: a repeated heading skips a suffix an earlier heading already holds', () => {
  const target = ['## Setup', '## Setup-1', '## Setup'].join('\n');
  const source = ['[a](T.md#setup)', '[b](T.md#setup-1)', '[c](T.md#setup-2)', '[d](T.md#setup-3)'].join('\n');
  assert.deepEqual(
    checkMarkdownLinks('docs/S.md', source, () => true, (p) => (p === 'docs/T.md' ? target : null)),
    [{ target: 'T.md', resolved: 'docs/T.md', line: 4, anchor: 'setup-3' }],
  );
});

test('checkMarkdownLinks: a percent-encoded fragment matches its decoded heading anchor', () => {
  const target = '## Café';
  const source = ['[a](T.md#caf%C3%A9)', '[b](T.md#café)', '[c](T.md#caf%C3%A8)', '[d](T.md#%E0%A4%A)'].join('\n');
  assert.deepEqual(
    checkMarkdownLinks('docs/S.md', source, () => true, (p) => (p === 'docs/T.md' ? target : null)),
    [
      { target: 'T.md', resolved: 'docs/T.md', line: 3, anchor: 'caf%C3%A8' },
      { target: 'T.md', resolved: 'docs/T.md', line: 4, anchor: '%E0%A4%A' },
    ],
  );
});

test('checkMarkdownLinks: a target with Windows line endings gives the same anchors', () => {
  const target = '# T\r\n## Custom heading {#my-id}\r\n## Plain\r\n';
  const source = ['[a](T.md#my-id)', '[b](T.md#plain)', '[c](T.md#custom-heading)'].join('\n');
  assert.deepEqual(
    checkMarkdownLinks('docs/S.md', source, () => true, (p) => (p === 'docs/T.md' ? target : null)),
    [{ target: 'T.md', resolved: 'docs/T.md', line: 3, anchor: 'custom-heading' }],
  );
});

test('documentation verdict never reads an anchored link target that is not a tracked file', () => {
  const contents = {
    'docs/A.md': '[x](../node_modules/pkg/README.md#usage)\n[y](sub.md#x)\n',
    'docs/sub.md/file.txt': 'x\n',
  };
  const read = (rel) => {
    assert.ok(rel === 'docs/A.md', `unexpected read: ${rel}`);
    return contents[rel];
  };
  assert.deepEqual(docLintVerdict({ files: Object.keys(contents), read, settings: readSettingsHeader(), allowEmpty: true }),
    { errors: [], advisories: [] });
});

test('ANTI-REGRESSION: retired guide links fail documentation validation even with legacy opt-out', () => {
  const guides = [
    'docs/AI-WORKFLOW.md',
    'docs/AI-WORKFLOW-board.md',
    'docs/AI-WORKFLOW-enforcement.md',
    'docs/AI-WORKFLOW-evidence.md',
    'docs/AI-WORKFLOW-job.md',
    'docs/AI-WORKFLOW-runtimes.md',
    'docs/AI-WORKFLOW-seats.md',
  ];
  const document = 'docs/A.md';
  const targets = [...guides, 'docs/AI-WORKFLOW-REFERENCE.md', '.agents/skills/shared-files/SKILL.md']
    .map((path) => `../${path}`);
  const contents = targets.map((target) => `[Reference](${target})`).join('\n');
  const errors = targets.map((target, index) =>
    `${document}:${index + 1} — dead Markdown link: \`${target}\` does not exist`);
  const verdict = (workflowGuides) => docLintVerdict({
    files: [document],
    read: () => contents,
    settings: {
      runtimes: ['claude'], greptile: false, herdr: false, docSweep: false,
      ...(workflowGuides === undefined ? {} : { workflowGuides }),
    },
    allowEmpty: true,
  });
  assert.deepEqual(verdict(false), { errors, advisories: [] });
  assert.deepEqual(verdict(undefined), { errors, advisories: [] });
  assert.deepEqual(verdict(true), { errors, advisories: [] });
});

test('documentation verdict preserves source-scoped path allowances', async (t) => {
  const fixture = fs.mkdtempSync(path.join(tmpdir(), 'doc-lint-scoped-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const modules = path.dirname(fileURLToPath(import.meta.url));
  for (const name of ['doc-lint-verdict.mjs', 'doc-lint-links.mjs', 'doc-lint-citations.mjs', 'runtimes.mjs']) {
    fs.copyFileSync(path.join(modules, name), path.join(fixture, name));
  }
  fs.copyFileSync(path.join(modules, 'doc-lint.mjs'), path.join(fixture, 'base-doc-lint.mjs'));
  fs.writeFileSync(path.join(fixture, 'doc-lint.mjs'), [
    "export * from './base-doc-lint.mjs';",
    "import { extractPathRefs as extract } from './base-doc-lint.mjs';",
    'export function extractPathRefs(text, sourcePath) {',
    "  return extract(text).filter(ref => sourcePath !== 'docs/allowed.md' || ref.path !== 'docs/external-repository');",
    '}',
  ].join('\n'));
  const { docLintVerdict: scopedVerdict } = await import(pathToFileURL(path.join(fixture, 'doc-lint-verdict.mjs')).href);
  const contents = {
    'docs/allowed.md': '`docs/external-repository`\n`docs/missing.md`',
    'docs/other.md': '`docs/external-repository`',
  };
  assert.deepEqual(scopedVerdict({
    files: Object.keys(contents),
    read: (rel) => contents[rel],
    settings: readSettingsHeader(),
    allowEmpty: true,
  }), {
    errors: [
      'docs/allowed.md:2 — dangling path ref: `docs/missing.md` does not exist',
      'docs/other.md:1 — dangling path ref: `docs/external-repository` does not exist',
    ],
    advisories: [],
  });
});
