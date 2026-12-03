// home-project.test.mjs: the home resolves a project only from its own project list.
// Run: node --test scripts/lib/home-project.test.mjs
//
// The home's board tools read and move for a project only when the home's own `.agents/home-projects.json`
// holds one unique entry for it whose clone's origin is that entry's repository; a home coordinator starts
// for it only when that entry is also marked `"coordinated": true`. Every expectation below is written by hand from the list format
// in the shared-files skill, the home marker rule of the verify-green hook and the job-under-a-home
// contract, on real folders and a real clone; only GitHub's answer to the owner's account type is faked.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homeProject, localHomeProject } from './home-project.mjs';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'home-project-')));
after(() => rmSync(base, { recursive: true, force: true }));

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

// A real clone of an empty repository, its origin then pointed at the GitHub address the entry names.
const source = join(base, 'source');
git(['init', '-q', source]);
function clone(folder, repository) {
  const path = join(base, 'projects', folder);
  git(['clone', '-q', source, path]);
  git(['-C', path, 'remote', 'set-url', 'origin', `https://github.com/${repository}.git`]);
  return path;
}
const enrolledClone = clone('enrolled', 'enrolled-owner/enrolled-repo');
const otherOriginClone = clone('other-origin', 'enrolled-owner/other-repo');
// Lowercased with every other character as `-` and cut to 16, both folder names give the key `enrolled-project`.
const firstKeyClone = clone('Enrolled.Project.One', 'enrolled-owner/project-one');
const secondKeyClone = clone('enrolled-project-two', 'enrolled-owner/project-two');
const idleFolder = join(base, 'projects', 'idle');
mkdirSync(idleFolder);
const plainFile = join(base, 'projects', 'not-a-folder');
writeFileSync(plainFile, 'not a folder\n');
const enrolledAlias = join(base, 'enrolled-alias');
symlinkSync(enrolledClone, enrolledAlias, 'junction');

// Whether this machine lets a test make a file symbolic link, which Windows allows only under Developer Mode or
// administrator rights. A local copy of factory-sync.test.mjs's probe, since the test files share no helper for it.
function fileSymlinksAvailable() {
  const dir = mkdtempSync(join(tmpdir(), 'home-project-probe-'));
  try {
    writeFileSync(join(dir, 'target'), '');
    symlinkSync('target', join(dir, 'link'), 'file');
    return true;
  } catch (error) {
    if (process.platform === 'win32' && /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM') return false;
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const FILE_SYMLINKS = fileSymlinksAvailable();

const entry = (overrides = {}) => ({
  name: 'enrolled',
  path: enrolledClone,
  repository: 'enrolled-owner/enrolled-repo',
  board: { tracker: 'github', owner: 'enrolled-owner', project: 7 },
  coordinated: true,
  ...overrides,
});
const idleEntry = { name: 'idle', path: idleFolder, repository: 'enrolled-owner/idle-repo', board: { tracker: 'github', owner: 'enrolled-owner', project: 3 } };

let homes = 0;
// A home folder whose `.agents/home-projects.json` holds `list`, written as JSON unless it is already text.
function home(list, { agents = 'folder', listFile = 'file' } = {}) {
  const root = join(base, `home-${(homes += 1)}`);
  mkdirSync(root);
  if (agents === 'absent') return root;
  const text = typeof list === 'string' ? list : JSON.stringify(list);
  const agentsFolder = agents === 'link' ? join(base, `agents-target-${homes}`) : join(root, '.agents');
  mkdirSync(agentsFolder);
  if (agents === 'link') symlinkSync(agentsFolder, join(root, '.agents'), 'junction');
  if (listFile === 'link') {
    const target = join(base, `list-target-${homes}.json`);
    writeFileSync(target, text);
    symlinkSync(target, join(agentsFolder, 'home-projects.json'), 'file');
  } else {
    writeFileSync(join(agentsFolder, 'home-projects.json'), text);
  }
  return root;
}

// GitHub's answer to the owner's account type: the only call the resolver may make to `gh`.
function fakeGh(type = 'User') {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (JSON.stringify(args) !== JSON.stringify(['api', 'users/enrolled-owner', '--jq', '.type'])) {
      throw new Error(`unexpected gh call: ${args.join(' ')}`);
    }
    return `${type}\n`;
  };
  return { gh, calls };
}

test('home project: only a unique coordinated entry whose clone is its repository resolves', (t) => {
  const good = fakeGh();
  assert.deepEqual(homeProject({ home: home({ projects: [entry(), idleEntry] }), name: 'enrolled', gh: good.gh }), {
    root: enrolledClone,
    repository: 'enrolled-owner/enrolled-repo',
    key: 'enrolled',
    board: { owner: 'enrolled-owner', ownerType: 'user', project: 7, repository: 'enrolled-repo' },
  });
  assert.deepEqual(good.calls, [['api', 'users/enrolled-owner', '--jq', '.type']]);

  /** @type {[string, string, string, RegExp][]} */
  const refused = [
    ['root not a home', home(null, { agents: 'absent' }), 'enrolled', /not a home/],
    ['.agents a symbolic link', home({ projects: [entry()] }, { agents: 'link' }), 'enrolled', /symbolic link/],
    ...(FILE_SYMLINKS ? /** @type {[string, string, string, RegExp][]} */ ([['the list a symbolic link', home({ projects: [entry()] }, { listFile: 'link' }), 'enrolled', /symbolic link/]]) : []),
    ['the list not JSON', home('{ "projects": ['), 'enrolled', /JSON/],
    ['the list of the wrong shape', home({ projects: {} }), 'enrolled', /array/],
    ['a non-boolean coordinated', home({ projects: [entry({ coordinated: 'true' })] }), 'enrolled', /boolean/],
    ['a duplicate name', home({ projects: [entry(), entry({ path: idleFolder, coordinated: false })] }), 'enrolled', /twice|duplicate|more than once/i],
    ['a duplicate real path', home({ projects: [entry(), { ...idleEntry, name: 'alias', path: enrolledAlias }] }), 'enrolled', /twice|duplicate|more than once/i],
    ['the name absent', home({ projects: [entry(), idleEntry] }), 'absent-project', /absent-project/],
    ['a relative path', home({ projects: [entry({ path: 'projects/enrolled' })] }), 'enrolled', /absolute/],
    ['a path not a folder', home({ projects: [entry({ path: plainFile })] }), 'enrolled', /folder|directory/],
    ['an origin not the entry\'s repository', home({ projects: [entry({ path: otherOriginClone })] }), 'enrolled', /origin/],
    ['two coordinated entries with one key', home({
      projects: [
        entry({ name: 'one', path: firstKeyClone, repository: 'enrolled-owner/project-one' }),
        entry({ name: 'two', path: secondKeyClone, repository: 'enrolled-owner/project-two' }),
      ],
    }), 'one', /enrolled-project(?![-\w])/],
  ];
  if (!FILE_SYMLINKS) t.diagnostic('the list-a-symbolic-link row is unavailable: Windows requires Developer Mode or administrator rights');
  for (const [row, root, name, cause] of refused) {
    assert.throws(() => homeProject({ home: root, name, gh: fakeGh().gh }), (error) => {
      const { message } = /** @type {Error} */ (error);
      assert.ok(message.includes('home-projects.json'), `${row}: ${message}`);
      assert.match(message, cause, row);
      return true;
    }, row);
  }
  const uncoordinated = home({ projects: [entry(), idleEntry] });
  assert.throws(() => localHomeProject({ home: uncoordinated, name: 'idle' }), (error) => {
    const { message } = /** @type {Error} */ (error);
    assert.ok(message.includes('home-projects.json'), message);
    assert.match(message, /coordinated/);
    return true;
  }, 'an existing uncoordinated entry, at the coordinator default');

  assert.throws(() => homeProject({ home: home({ projects: [entry()] }), name: 'enrolled', gh: fakeGh('Bot').gh }), (error) => {
    const { message } = /** @type {Error} */ (error);
    assert.ok(message.includes('home-projects.json'), message);
    assert.match(message, /Bot/);
    return true;
  }, 'an owner type other than User or Organization');
});

// The board tools read an enrolled board's issues in the board owner's repository, so an entry whose repository
// another account owns would have its cards read from the wrong repository. The clone's origin is the entry's
// repository here, so only the owner comparison can refuse it.
test('home project: an entry whose repository owner is not its board owner is refused', () => {
  const otherOwnerClone = clone('other-owner', 'other-owner/enrolled-repo');
  const root = home({ projects: [entry({ path: otherOwnerClone, repository: 'other-owner/enrolled-repo' })] });
  assert.throws(() => homeProject({ home: root, name: 'enrolled', gh: fakeGh().gh }), (error) => {
    const { message } = /** @type {Error} */ (error);
    assert.ok(message.includes('home-projects.json'), message);
    assert.ok(message.includes('other-owner'), message);
    assert.ok(message.includes('enrolled-owner'), message);
    return true;
  });
});

test('home project: a board number below one is refused, the origin compares without case, and an organization owner resolves', () => {
  assert.throws(() => homeProject({
    home: home({ projects: [entry({ board: { tracker: 'github', owner: 'enrolled-owner', project: 0 } })] }),
    name: 'enrolled',
    gh: fakeGh().gh,
  }), (error) => {
    assert.ok(/** @type {Error} */ (error).message.includes('home-projects.json'));
    return true;
  }, 'a board project number of 0');

  const mixedCaseClone = clone('mixed-case', 'Enrolled-Owner/Enrolled-Repo');
  assert.equal(
    homeProject({ home: home({ projects: [entry({ path: mixedCaseClone })] }), name: 'enrolled', gh: fakeGh().gh }).repository,
    'enrolled-owner/enrolled-repo',
    'an origin that differs from the entry only in letter case',
  );

  const organizationClone = clone('organization', 'enrolled-org/enrolled-repo');
  /** @type {string[][]} */
  const calls = [];
  const gh = (/** @type {string[]} */ args) => {
    calls.push(args);
    return 'Organization\n';
  };
  const organization = homeProject({
    home: home({
      projects: [entry({
        path: organizationClone,
        repository: 'enrolled-org/enrolled-repo',
        board: { tracker: 'github', owner: 'enrolled-org', project: 7 },
      })],
    }),
    name: 'enrolled',
    gh,
  });
  assert.equal(organization.board.ownerType, 'organization');
  assert.deepEqual(calls, [['api', 'users/enrolled-org', '--jq', '.type']]);
});

// The board tools serve every project the owner's list names, while the coordinator starts only for an enrolled one,
// so one listed entry with `coordinated` omitted resolves for the first and is refused by the second.
test('home project: a listed entry not marked coordinated resolves for the board tools and is refused for the coordinator', () => {
  const listedClone = clone('listed', 'enrolled-owner/listed-repo');
  const listed = { name: 'listed', path: listedClone, repository: 'enrolled-owner/listed-repo', board: { tracker: 'github', owner: 'enrolled-owner', project: 5 } };
  const root = home({ projects: [entry(), listed] });

  const board = fakeGh();
  assert.deepEqual(homeProject({ home: root, name: 'listed', gh: board.gh }), {
    root: listedClone,
    repository: 'enrolled-owner/listed-repo',
    key: 'listed',
    board: { owner: 'enrolled-owner', ownerType: 'user', project: 5, repository: 'listed-repo' },
  });
  assert.deepEqual(board.calls, [['api', 'users/enrolled-owner', '--jq', '.type']]);

  assert.throws(() => localHomeProject({ home: root, name: 'listed' }), (error) => {
    const { message } = /** @type {Error} */ (error);
    assert.ok(message.includes(`${join(root, '.agents', 'home-projects.json')}: project "listed" is not marked "coordinated": true`), message);
    return true;
  });
});
