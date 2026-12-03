import { closeSync, lstatSync, openSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { assignmentDisposition, MAX_ASSIGNMENT_BYTES, REDACTION_MARKER } from './child-dispatch-screen.mjs';

const PRIMARY_WAIT_MS = 100;
const MAX_DATE_TIMESTAMP = 8_640_000_000_000_000n;
const STORED_TEXT = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const SCHEMA_VERSION = 2;
const SQLITE_BUSY = 5;
const SQLITE_FULL = 13;
// Pending storage is read whole on every send, so it stays small. The reporting database keeps every record until
// the project's archive is deleted, and its limit only stops a runaway sender from filling the disk.
export const QUEUE = { file: 'queue.sqlite', table: 'pending', timeout: PRIMARY_WAIT_MS, maxBytes: 8 * 1024 * 1024 };
export const PROJECTION = { file: 'records.sqlite', table: 'records', timeout: 0, maxBytes: 1024 * 1024 * 1024 };
const KEY_FILTER = 'runtime = ? AND session = ? AND send_id = ?';

function validIdentifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^A-Za-z0-9._:-]/u.test(value);
}

// Codex names a child by its canonical agent path. The caller chooses each task name in it, so a name shaped like a
// credential is refused before the path is kept as a link or a target.
export function validCodexChild(value) {
  return typeof value === 'string' && value.length <= 128 && /^\/root(?:\/[a-z0-9_]+)+$/u.test(value)
    && assignmentDisposition(value).kind === 'exact';
}

function validMetadata({ runtime, session, sendId, operation, target }) {
  return (runtime === 'claude' || runtime === 'codex') && validIdentifier(session) && validIdentifier(sendId)
    && ((operation === 'start' && target === null)
      || (operation === 'follow' && (runtime === 'codex' ? validCodexChild(target) : validIdentifier(target))));
}

function privateFile(path) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid?.() || (file.mode & 0o7777) !== 0o600)) {
    throw new Error('Unsafe dispatch store file');
  }
  return file;
}

function openStore(directory, { file, timeout, maxBytes }, create) {
  const path = join(directory, file);
  const journal = file + '-journal';
  // A DELETE journal may be needed for crash recovery. Refuse other sidecars and any file alias that could redirect it.
  if (readdirSync(directory).some((entry) => entry.startsWith(file + '-') && entry !== journal)) {
    throw new Error('Unexpected dispatch store sidecar');
  }
  let main = privateFile(path);
  if (privateFile(join(directory, journal)) && !main) {
    // The file and journal can appear while another writer initializes the store.
    main = privateFile(path);
    if (!main) throw new Error('Dispatch store journal has no database');
  }
  if (!main && file === QUEUE.file && lstatSync(join(directory, PROJECTION.file), { throwIfNoEntry: false })) {
    // Recheck for concurrent initialization before reporting a gap that creating a new queue would conceal.
    main = privateFile(path);
    if (!main) throw new Error('Dispatch projection has no queue');
  }
  if (!main) {
    if (!create) return undefined;
    if (process.getuid === undefined) throw new Error('Dispatch store file privacy is unavailable');
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
    main = privateFile(path);
  }
  if (!main || main.size > maxBytes) throw new Error('Dispatch store file is unavailable');
  const database = new DatabaseSync(pathToFileURL(path).href + '?mode=rw', { timeout });
  try {
    database.exec('PRAGMA synchronous = FULL; PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY');
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export function transaction(database, work) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
  }
}

/** @param {DatabaseSync} database */
export function verifyStore(database, { table, maxBytes }, initialize = false) {
  const schema = `CREATE TABLE ${table} (
    runtime TEXT NOT NULL,
    session TEXT NOT NULL,
    send_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    target TEXT,
    body BLOB NOT NULL,
    body_kind TEXT NOT NULL CHECK (body_kind IN ('exact', 'redacted')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (runtime, session, send_id)
  ) STRICT, WITHOUT ROWID`;
  if (database.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete') {
    throw new Error('Unexpected dispatch store journal mode');
  }
  const location = database.location();
  const file = location && privateFile(location);
  if (!file || file.size > maxBytes) throw new Error('Dispatch store file is unavailable');
  const version = database.prepare('PRAGMA user_version').get()?.user_version;
  if (initialize && version === 0 && file.size === 0) {
    // BEGIN IMMEDIATE initializes page one in memory even for an empty file.
    database.exec(schema + '; PRAGMA user_version = ' + SCHEMA_VERSION);
    return;
  }
  const objects = database.prepare('SELECT sql FROM sqlite_schema').all();
  if (version !== SCHEMA_VERSION || objects.length !== 1 || objects[0].sql !== schema) {
    throw new Error('Unknown dispatch store schema');
  }
}

function prepareStore(database, store) {
  verifyStore(database, store, true);
  const pageSize = database.prepare('PRAGMA page_size').get()?.page_size;
  if (typeof pageSize !== 'number') throw new Error('Unknown dispatch store page size');
  const maxPages = Math.floor(store.maxBytes / pageSize);
  if (database.prepare(`PRAGMA max_page_count = ${maxPages}`).get()?.max_page_count !== maxPages) {
    throw new Error('Dispatch store exceeds its page budget');
  }
}

function key(row) {
  return [row.runtime, row.session, row.send_id];
}

function validStoredTimestamp(value) {
  return typeof value === 'bigint' && value >= 0n && value <= MAX_DATE_TIMESTAMP;
}

function safeStoredRow(row) {
  if (!validMetadata({ ...row, sendId: row.send_id }) || !validStoredTimestamp(row.created_at)
    || (row.body_kind !== 'exact' && row.body_kind !== 'redacted')
    || !(row.body instanceof Uint8Array) || row.body.byteLength > MAX_ASSIGNMENT_BYTES) return false;
  let text;
  try {
    text = STORED_TEXT.decode(row.body);
  } catch {
    return false;
  }
  // Only rows written as redacted must contain a replacement marker.
  if (row.body_kind === 'redacted' && !text.includes(REDACTION_MARKER)) return false;
  const disposition = assignmentDisposition(text);
  return disposition.kind === 'exact' && disposition.text === text;
}

function samePayload(stored, row) {
  const { operation, target, body, body_kind } = row;
  return validStoredTimestamp(stored.created_at) && stored.operation === operation && stored.target === target
    && stored.body_kind === body_kind && stored.body instanceof Uint8Array && Buffer.from(stored.body).equals(body);
}

/** @param {DatabaseSync} database */
function lookup(database, table) {
  const statement = database.prepare(`SELECT operation, target, body, body_kind, created_at FROM ${table} WHERE ${KEY_FILTER}`);
  statement.setReadBigInts(true);
  return statement;
}

function insert(database, table) {
  const statement = database.prepare(`INSERT INTO ${table} (runtime, session, send_id, operation, target, body, body_kind, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  return (row) => statement.run(...key(row), row.operation, row.target, row.body, row.body_kind, row.created_at);
}

/** @param {DatabaseSync} queue */
function drain(directory, queue, active) {
  return transaction(queue, () => {
    prepareStore(queue, QUEUE);
    const scan = queue.prepare('SELECT * FROM pending ORDER BY runtime, session, send_id');
    // Keep out-of-range SQLite integers local to the corrupt row instead of aborting the entire scan.
    scan.setReadBigInts(true);
    const pending = scan.all();
    if (pending.length === 0 && !active) return { state: 'complete', inserted: 0 };
    let projection;
    const projected = [];
    let inserted = 0;
    let activeInserted = 0;
    let activeMatches = false;
    try {
      projection = openStore(directory, PROJECTION, true);
      if (!projection) throw new Error('Dispatch projection is unavailable');
      transaction(projection, () => {
        prepareStore(projection, PROJECTION);
        const find = lookup(projection, PROJECTION.table);
        const add = insert(projection, PROJECTION.table);
        for (const row of pending) {
          if (!safeStoredRow(row)) continue;
          const existing = find.get(...key(row));
          if (existing && !samePayload(existing, row)) continue;
          if (!existing) {
            add(row);
            inserted++;
            if (active && row.runtime === active.runtime && row.session === active.session && row.send_id === active.send_id) {
              activeInserted = 1;
            }
          }
          projected.push(row);
        }
        if (active) {
          const existing = find.get(...key(active));
          activeMatches = existing !== undefined && samePayload(existing, active);
        }
      });
    } catch (error) {
      const code = sqliteCode(error);
      if (code === SQLITE_BUSY) return { state: 'pending', inserted: 0 };
      return { state: 'pending', inserted: 0, reason: code === SQLITE_FULL ? 'storage-full' : 'unavailable' };
    } finally {
      projection?.close();
    }
    // The projection commits first. A crash here leaves rows that replay against their committed bytes.
    const remove = queue.prepare(`DELETE FROM pending WHERE ${KEY_FILTER}`);
    for (const row of projected) remove.run(...key(row));
    if (active) return { state: activeMatches ? 'recorded' : 'conflict', inserted: activeMatches ? activeInserted : 0 };
    return { state: projected.length === pending.length ? 'complete' : 'conflict', inserted };
  });
}

function sqliteCode(error) {
  const { errcode } = /** @type {{ errcode?: number }} */ (error);
  return errcode === undefined ? undefined : errcode & 0xff;
}

// The caller supplies a prevalidated private project directory.
export function recordOccurrence(directory, occurrence) {
  const disposition = assignmentDisposition(occurrence?.body);
  if (disposition.kind === 'skipped') return { state: 'skipped', inserted: 0, reason: disposition.reason };
  if (!validMetadata(occurrence)) return { state: 'skipped', inserted: 0, reason: 'invalid' };
  const { runtime, session, sendId, operation, target } = occurrence;
  const row = {
    runtime, session, send_id: sendId, operation, target, body: Buffer.from(disposition.text, 'utf8'),
    body_kind: disposition.kind, created_at: Date.now(),
  };
  let queue;
  try {
    queue = openStore(directory, QUEUE, true);
    if (!queue) throw new Error('Dispatch queue is unavailable');
    const accepted = transaction(queue, () => {
      prepareStore(queue, QUEUE);
      const existing = lookup(queue, QUEUE.table).get(...key(row));
      if (existing) return samePayload(existing, row);
      insert(queue, QUEUE.table)(row);
      return true;
    });
    try {
      const result = drain(directory, queue, row);
      return accepted ? result : { state: 'conflict', inserted: 0 };
    } catch {
      return accepted ? { state: 'pending', inserted: 0, reason: 'unavailable' } : { state: 'conflict', inserted: 0 };
    }
  } catch (error) {
    if (sqliteCode(error) === SQLITE_FULL) return { state: 'skipped', inserted: 0, reason: 'storage-full' };
    return { state: 'failed', inserted: 0, reason: 'unavailable' };
  } finally {
    queue?.close();
  }
}

export function reconcileOccurrences(directory) {
  let queue;
  try {
    queue = openStore(directory, QUEUE, false);
    return queue ? drain(directory, queue, undefined) : { state: 'complete', inserted: 0 };
  } catch {
    return { state: 'failed', inserted: 0, reason: 'unavailable' };
  } finally {
    queue?.close();
  }
}
