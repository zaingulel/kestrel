import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, realpathSync, renameSync, rmSync,
  rmdirSync, unlinkSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import {
  PROJECTION, QUEUE, recordOccurrence, reconcileOccurrences, transaction, validCodexChild, verifyStore,
} from './child-dispatch-store.mjs';
import { gitEnvironment } from './factory-sync.mjs';
import { gitExecutable } from './posix-shell.mjs';

const CONTROL = 'selection.sqlite';
const ARCHIVE = 'archive';
const STORES = [{ ...QUEUE, identity: 'queue_id' }, { ...PROJECTION, identity: 'projection_id' }];
const MAX_CHILD_LINKS = 1024;
const MAX_EVENT_BYTES = 1024 * 1024;
// Sends that overlap wait their turn for the selection instead of losing an assignment the queue never saw.
const SELECTION_WAIT_MS = 2000;
const ROLLBACK_MAGIC = Buffer.from('d9d505f920a163d7', 'hex');
const CONTROL_SCHEMA = 'CREATE TABLE selection (project TEXT PRIMARY KEY, phase TEXT NOT NULL, repository_id TEXT, '
  + 'archive_id TEXT, queue_id TEXT, projection_id TEXT) STRICT, WITHOUT ROWID';
const CHILD_LINK_SCHEMA = 'CREATE TABLE child_link (runtime TEXT NOT NULL, sender TEXT NOT NULL, child TEXT NOT NULL, '
  + 'linked_at INTEGER NOT NULL, PRIMARY KEY (runtime, sender, child)) STRICT, WITHOUT ROWID';

/** @returns {never} */
function unavailable() {
  // The public boundary reports a fixed state, even when a filesystem or SQLite error carries local paths.
  throw new Error('Dispatch archive unavailable');
}

function gitDirectory(cwd, argument) {
  const git = gitExecutable();
  if (!git) return unavailable();
  const bytes = execFileSync(git, ['rev-parse', '--path-format=absolute', argument], {
    cwd, env: gitEnvironment(), stdio: ['ignore', 'pipe', 'ignore'],
  });
  const output = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const path = output.slice(0, -1);
  if (!output.endsWith('\n') || !isAbsolute(path)) return unavailable();
  const physical = realpathSync.native(path);
  if (!lstatSync(physical).isDirectory()) return unavailable();
  return physical;
}

function contains(directory, path) {
  const offset = relative(directory, path);
  return offset === '' || (!isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep));
}

function checkAcl(path, ancestor) {
  if (process.platform !== 'darwin') return;
  // Escape line breaks in file names so that only ls's own ACL records can be parsed as entries.
  const listing = execFileSync('/bin/ls', ['-blde', path], {
    encoding: 'utf8', env: { LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const lines = listing.trimEnd().split('\n');
  const flags = /^[d-][rwxstST-]{9}([ +@])/.exec(lines[0]);
  if (!flags || (flags[1] === '+' && lines.length === 1)) return unavailable();
  const owner = 'user:' + userInfo().username;
  const ancestorReadRights = new Set(['list', 'read', 'search', 'execute', 'readattr', 'readextattr', 'readsecurity',
    'file_inherit', 'directory_inherit', 'limit_inherit', 'inherited']);
  for (const line of lines.slice(1)) {
    const entry = /^\s*\d+: (.+?) (?:inherited )?(allow|deny) (\S+)$/.exec(line);
    if (!entry) return unavailable();
    const [, principal, effect, grants] = entry;
    if (effect === 'deny' || principal === owner || principal === 'user:root') continue;
    const rights = grants.split(',');
    if (!ancestor || (!rights.includes('only_inherit') && rights.some((right) => !ancestorReadRights.has(right)))) {
      return unavailable();
    }
  }
}

function statPath(path) {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

function ownerId() {
  if (typeof process.getuid !== 'function') return unavailable();
  return BigInt(process.getuid());
}

function privateDirectory(path) {
  const stat = statPath(path);
  if (!stat?.isDirectory() || stat.uid !== ownerId() || (stat.mode & 0o7777n) !== 0o700n
    || realpathSync.native(path) !== path) return unavailable();
  checkAcl(path, false);
  return stat;
}

function privateFile(path) {
  const stat = statPath(path);
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== ownerId() || (stat.mode & 0o7777n) !== 0o600n) {
    return unavailable();
  }
  checkAcl(path, false);
  return stat;
}

function hasRepository(path) {
  const marker = join(path, '.git');
  const stat = statPath(marker);
  if (stat && (!stat.isDirectory() || statPath(join(marker, 'HEAD')))) return true;
  return Boolean(statPath(join(path, 'HEAD')) && statPath(join(path, 'objects')));
}

function stateDirectory(cwd, options, create) {
  const root = options?.stateRoot ?? join(userInfo().homedir, '.fabraik-child-dispatch');
  if (!isAbsolute(root) || resolve(root) !== root) return unavailable();
  // No project can be selected where file ownership cannot be checked, so with no archive there none is selected.
  if (!create && typeof process.getuid !== 'function' && !statPath(root)) return undefined;
  const uid = ownerId();
  const common = gitDirectory(cwd, '--git-common-dir');
  const checkout = gitDirectory(cwd, '--show-toplevel');
  if (contains(common, root) || contains(checkout, root)) return unavailable();
  const ancestors = [];
  for (let path = dirname(root); ; path = dirname(path)) {
    ancestors.unshift(path);
    if (path === dirname(path)) break;
  }
  for (const path of ancestors) {
    const stat = statPath(path);
    if (!stat?.isDirectory() || (stat.uid !== 0n && stat.uid !== uid)
      || ((stat.mode & 0o022n) !== 0n && (stat.mode & 0o1000n) === 0n)
      || realpathSync.native(path) !== path || hasRepository(path)) return unavailable();
    checkAcl(path, true);
  }
  if (!statPath(root)) {
    if (!create) return undefined;
    try {
      mkdirSync(root, { mode: 0o700 });
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
  }
  privateDirectory(root);
  if (hasRepository(root)) return unavailable();
  // The path names the project. The directory's own identity tells apart a repository that later takes that path.
  return { root, project: createHash('sha256').update(common).digest('hex'), repository: identity(statPath(common)) };
}

function identity(stat) {
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function createPrivateFile(path) {
  closeSync(openSync(path, 'wx', 0o600));
  return identity(privateFile(path));
}

function checkJournal(path) {
  let stat;
  try {
    stat = privateFile(path);
  } catch (error) {
    // A journal its transaction removed during these checks was never this command's to judge.
    if (statPath(path)) throw error;
    return false;
  }
  // A transaction in another process creates its journal empty and removes it on commit. SQLite ignores an empty one.
  if (!stat || stat.size === 0n) return false;
  // Accept SQLite's synced rollback header and unsynced zero signature, with a valid sector/page layout.
  const header = Buffer.alloc(28);
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return false;
    throw error;
  }
  try {
    if (readSync(fd, header) !== header.length) return unavailable();
  } finally {
    closeSync(fd);
  }
  const magic = header.subarray(0, 8);
  const sector = header.readUInt32BE(20);
  const page = header.readUInt32BE(24);
  const validSize = (size) => size >= 512 && size <= 65536 && (size & (size - 1)) === 0;
  if ((!magic.equals(ROLLBACK_MAGIC) && magic.some((byte) => byte !== 0)) || !validSize(sector) || !validSize(page)) {
    return unavailable();
  }
  return true;
}

function openDatabase(path, timeout = 0) {
  const database = new DatabaseSync(pathToFileURL(path).href + '?mode=rw', { timeout });
  try {
    database.exec('PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON');
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function createArchive(directory) {
  const path = join(directory, ARCHIVE);
  if (statPath(path)) {
    // A selection interrupted before it committed leaves this directory holding at most its empty stores.
    privateDirectory(path);
    const files = readdirSync(path).map((entry) => join(path, entry));
    // Nothing is removed until every entry has proved to be an empty store.
    if (files.some((file) => !STORES.some((store) => join(path, store.file) === file) || privateFile(file)?.size !== 0n)) {
      return unavailable();
    }
    files.forEach((file) => unlinkSync(file));
    rmdirSync(path);
  }
  mkdirSync(path, { mode: 0o700 });
  const archive = identity(privateDirectory(path));
  return [archive, ...STORES.map(({ file }) => createPrivateFile(join(path, file)))];
}

function inspectArchive(directory, selection, deleting = false) {
  const path = join(directory, ARCHIVE);
  if (deleting && !statPath(path)) return undefined;
  if (identity(privateDirectory(path)) !== selection.archive_id) return unavailable();
  const names = STORES.flatMap(({ file }) => [file, file + '-journal']);
  if (readdirSync(path).some((entry) => !names.includes(entry))) return unavailable();
  const files = STORES.map((store) => {
    const main = join(path, store.file);
    const stat = privateFile(main);
    if (stat ? identity(stat) !== selection[store.identity] : !deleting) return unavailable();
    const journal = checkJournal(main + '-journal');
    if (journal && !stat) return unavailable();
    return { ...store, main, stat };
  });
  return { path, files };
}

function isIdentity(value) {
  return typeof value === 'string' && /^\d+:\d+:\d+$/.test(value);
}

function controlState(database, project) {
  const objects = database.prepare('SELECT sql FROM sqlite_schema ORDER BY name').all();
  if (objects.length !== 2 || objects[0].sql !== CHILD_LINK_SCHEMA || objects[1].sql !== CONTROL_SCHEMA
    || database.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete') return unavailable();
  const rows = database.prepare('SELECT * FROM selection').all();
  const selection = rows[0];
  if (rows.length !== 1 || selection.project !== project) return unavailable();
  const ids = [selection.repository_id, selection.archive_id, selection.queue_id, selection.projection_id];
  const valid = selection.phase === 'inactive' ? ids.every((value) => value === null)
    : (selection.phase === 'selected' || selection.phase === 'deleting') && ids.every(isIdentity);
  if (!valid || (selection.phase !== 'selected' && database.prepare('SELECT 1 FROM child_link LIMIT 1').get())) {
    return unavailable();
  }
  return selection;
}

/** @param {(string | null)[]} ids */
function setSelection(database, project, phase, ids = [null, null, null, null]) {
  database.prepare('UPDATE selection SET phase = ?, repository_id = ?, archive_id = ?, queue_id = ?, projection_id = ? '
    + 'WHERE project = ?').run(phase, ...ids, project);
}

function publishProject(root, directory, project) {
  const stage = mkdtempSync(join(root, '.select-'));
  const clean = [];
  try {
    privateDirectory(stage);
    const control = join(stage, CONTROL);
    clean.push(control, control + '-journal');
    createPrivateFile(control);
    const database = openDatabase(control);
    try {
      database.exec(CONTROL_SCHEMA + ';' + CHILD_LINK_SCHEMA);
      database.prepare("INSERT INTO selection VALUES (?, 'inactive', NULL, NULL, NULL, NULL)").run(project);
    } finally {
      database.close();
    }
    if (statPath(directory)) return;
    try {
      // A competing publisher always has a control file, so rename cannot replace its directory.
      renameSync(stage, directory);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(/** @type {NodeJS.ErrnoException} */ (error).code ?? '') || !statPath(directory)) {
        throw error;
      }
    }
  } finally {
    if (statPath(stage)) {
      for (const path of clean) if (privateFile(path)) unlinkSync(path);
      rmdirSync(stage);
    }
  }
}

function withControl(cwd, options, create, work) {
  try {
    const state = stateDirectory(cwd, options, create);
    if (!state) return { state: 'unselected' };
    const { root, project, repository } = state;
    const directory = join(root, project);
    if (!statPath(directory)) {
      if (!create) return { state: 'unselected' };
      publishProject(root, directory, project);
    }
    privateDirectory(directory);
    const control = join(directory, CONTROL);
    if (readdirSync(directory).some((entry) => ![CONTROL, CONTROL + '-journal', ARCHIVE].includes(entry))
      || !privateFile(control)) return unavailable();
    checkJournal(control + '-journal');
    const database = openDatabase(control, SELECTION_WAIT_MS);
    try {
      return work(database, directory, project, repository);
    } finally {
      database.close();
    }
  } catch {
    return { state: 'failed', reason: 'unavailable' };
  }
}

function withSelected(cwd, options, work) {
  return withControl(cwd, options, false, (database, directory, project, repository) => transaction(database, () => {
    const selection = controlState(database, project);
    if (selection.phase === 'deleting') return { state: 'incomplete' };
    if (selection.phase === 'inactive') {
      if (statPath(join(directory, ARCHIVE))) return unavailable();
      return { state: 'unselected' };
    }
    // Another repository that took this path keeps out of the archive until delete removes it.
    if (selection.repository_id !== repository) return unavailable();
    return work(inspectArchive(directory, selection), database);
  }));
}

function countRecords(store) {
  if (privateFile(store.main)?.size === 0n) return 0;
  // Only a connection that may write undoes a write that stopped midway, which the count must not include.
  const database = openDatabase(store.main);
  try {
    verifyStore(database, store);
    const count = database.prepare('SELECT count(*) AS total FROM ' + store.table).get()?.total;
    if (typeof count !== 'number') return unavailable();
    return count;
  } finally {
    database.close();
  }
}

const isNativeId = (value) => typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/u.test(value);

// Each runtime's recorder reads one bounded hook event from standard input.
export async function readDispatchEvent() {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > MAX_EVENT_BYTES) return unavailable();
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)));
}

// A send belongs to the root session, or to the agent inside it that made the call.
export function dispatchSender({ cwd, session_id: root, agent_id: caller, tool_use_id: sendId }) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || !isNativeId(root) || !isNativeId(sendId)
    || (caller !== undefined && !isNativeId(caller))) return unavailable();
  const session = caller === undefined ? root : root + ':' + caller;
  if (session.length > 128) return unavailable();
  return { cwd, session, sendId };
}

// What a recorder reports for a capture: nothing for a kept or unselected send, a named line for a gap it can name.
export function captureNotice({ state, reason }) {
  if (state === 'unselected' || state === 'recorded' || state === 'linked') return undefined;
  if (reason === 'storage-full') return 'Child dispatch archive gap (storage full).';
  if (state === 'pending') return 'Child dispatch archive projection pending.';
  if (state === 'unverified-target') return 'Child dispatch archive gap (unverified target).';
  if (state === 'skipped') return 'Child dispatch archive gap (assignment excluded).';
  return unavailable();
}

export function selectProject(cwd, options) {
  return withControl(cwd, options, true, (database, directory, project, repository) => transaction(database, () => {
    const selection = controlState(database, project);
    if (selection.phase === 'deleting') return { state: 'incomplete' };
    if (selection.phase === 'inactive') {
      setSelection(database, project, 'selected', [repository, ...createArchive(directory)]);
    } else if (selection.repository_id !== repository) return unavailable();
    else inspectArchive(directory, selection);
    return { state: 'selected' };
  }));
}

export function captureChildDispatch(cwd, occurrence, options) {
  return withSelected(cwd, options, (archive) => recordOccurrence(archive.path, occurrence));
}

function validLink(runtime, sender, child) {
  return typeof sender === 'string' && sender.length <= 128 && /^[A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?$/u.test(sender)
    && (runtime === 'codex' ? validCodexChild(child)
      : runtime === 'claude' && typeof child === 'string' && /^[A-Za-z0-9._-]{1,128}$/u.test(child));
}

function linkChild(database, runtime, sender, child) {
  if (!validLink(runtime, sender, child)) return unavailable();
  if (database.prepare('SELECT 1 FROM child_link WHERE runtime = ? AND sender = ? AND child = ?').get(runtime, sender, child)) {
    return;
  }
  // A full table gives up its oldest links, so a new child is always reachable.
  database.prepare('DELETE FROM child_link WHERE (runtime, sender, child) IN (SELECT runtime, sender, child '
    + 'FROM child_link ORDER BY linked_at DESC, runtime, sender, child LIMIT -1 OFFSET ?)').run(MAX_CHILD_LINKS - 1);
  database.prepare('INSERT INTO child_link VALUES (?, ?, ?, ?)').run(runtime, sender, child, Date.now());
}

// A sender reaches only a child it launched. Codex also accepts that child's task name alone, which names the one
// linked path ending in it because every child of one sender shares the sender's own path.
function linkedChild(database, runtime, sender, target) {
  if (typeof target !== 'string') return undefined;
  const suffix = runtime === 'codex' && /^[a-z0-9_]+$/u.test(target) ? '/' + target : null;
  return database.prepare('SELECT child FROM child_link WHERE runtime = ? AND sender = ? '
    + 'AND (child = ? OR substr(child, -length(?)) = ?)').get(runtime, sender, target, suffix, suffix)?.child;
}

export function rememberChild(cwd, runtime, sender, child) {
  return withSelected(cwd, undefined, (_archive, database) => {
    linkChild(database, runtime, sender, child);
    return { state: 'linked' };
  });
}

// Codex confirms a launch and names its child in one event, so the occurrence and the link share one selection lock.
export function captureLinkedStart(cwd, occurrence, child) {
  return withSelected(cwd, undefined, (archive, database) => {
    // An unusable child is refused before its assignment is kept. A launch whose assignment could not be kept still
    // names a child that later sends reach.
    linkChild(database, occurrence.runtime, occurrence.session, child);
    return recordOccurrence(archive.path, occurrence);
  });
}

export function captureLinkedFollow(cwd, occurrence) {
  return withSelected(cwd, undefined, (archive, database) => {
    // Keep the link and the write under the same selection lock across delete and reselect.
    const target = linkedChild(database, occurrence.runtime, occurrence.session, occurrence.target);
    if (target === undefined) return { state: 'unverified-target' };
    return recordOccurrence(archive.path, { ...occurrence, target });
  });
}

export function statusProject(cwd, options) {
  return withSelected(cwd, options, (archive) => {
    const [queue, projection] = archive.files;
    if (countRecords(queue) > 0) {
      const repair = reconcileOccurrences(archive.path);
      if (repair.reason === 'storage-full') return { state: 'failed', reason: 'storage-full' };
      if (repair.state === 'failed' || repair.state === 'conflict' || 'reason' in repair) return unavailable();
    }
    return { state: 'selected', retained: countRecords(projection), pending: countRecords(queue) };
  });
}

export function deleteProject(cwd, options) {
  return withControl(cwd, options, false, (database, directory, project) => {
    const previous = transaction(database, () => {
      const selection = controlState(database, project);
      if (selection.phase === 'selected') {
        database.prepare("UPDATE selection SET phase = 'deleting' WHERE project = ?").run(project);
        database.exec('DELETE FROM child_link');
      } else if (selection.phase === 'inactive' && statPath(join(directory, ARCHIVE))) return unavailable();
      return selection;
    });
    if (previous.phase === 'inactive') return { state: 'unselected' };
    // Persist deselection before unlinking, so a crash can leave only a retryable deletion.
    return transaction(database, () => {
      const selection = controlState(database, project);
      if (selection.phase === 'deleting' && selection.archive_id === previous.archive_id) {
        const archive = inspectArchive(directory, selection, true);
        if (archive) {
          for (const { main, stat } of archive.files) {
            // An empty journal counts as none above, yet still has to leave with its store.
            rmSync(main + '-journal', { force: true });
            if (stat) unlinkSync(main);
          }
          rmdirSync(archive.path);
        }
        setSelection(database, project, 'inactive');
      }
      return { state: 'deleted' };
    });
  });
}
