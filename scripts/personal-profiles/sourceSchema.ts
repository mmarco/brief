/**
 * The schema of a SOURCE profile, read before any copy (add-personal-test-profiles task 5.4). SQLite never opens the
 * source: a read-only open of a closed write-ahead-log database makes `-wal` and `-shm` files in the source directory
 * (found in task 3.2). The reader reads the file bytes instead, and only reads them:
 *
 * - the database header (page size, reserved bytes, text encoding);
 * - the committed frames of the write-ahead log (`brief.db-wal`), when it has any: a frame counts only when its salts
 *   match the log header, its checksum chain is valid, and a commit frame follows it. A committed frame replaces the
 *   page in the database file, as SQLite reads it;
 * - the table b-tree of the schema table (page 1) and of `schema_migrations`, with overflow pages.
 *
 * Then `schemaDatabase` makes the tables of that schema in an in-memory database, and `sourceSchemaCoverage` compares
 * them with the column classes (columnClasses.ts) as the anonymize step does on the copy.
 * File format: https://www.sqlite.org/fileformat2.html.
 */
import Database from 'better-sqlite3';
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { loadSqliteVec } from '../../src/main/sqliteVecExtension';
import type { Db } from '../../src/db/index';
import { COLUMN_CLASSES, isDerivedTable, schemaTables, unclassifiedColumns } from './columnClasses';

export interface SchemaEntry {
  type: string;
  name: string;
  tableName: string;
  sql: string | null;
}

export interface SourceSchema {
  entries: SchemaEntry[];
  /** The highest version in `schema_migrations`, or null when the table is missing or empty. */
  version: number | null;
}

/** A stop of the schema read. The message names the file part, never a value. */
export class SourceSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceSchemaError';
  }
}

const MAGIC = 'SQLite format 3\u0000';
const WAL_MAGIC_LE = 0x377f0682;
const WAL_MAGIC_BE = 0x377f0683;
const WAL_HEADER = 32;
const FRAME_HEADER = 24;
const MAX_DEPTH = 40;

type Value = string | number | Buffer | null;

function readAt(fd: number, length: number, position: number): Buffer {
  const out = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, out, done, length - done, position + done);
    if (n === 0) break;
    done += n;
  }
  return done === length ? out : out.subarray(0, done);
}

/** A SQLite varint at `offset`: the value and its length in bytes. */
function varint(buf: Buffer, offset: number): [number, number] {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    const byte = buf[offset + i]!;
    value = value * 128 + (byte & 0x7f);
    if (byte < 0x80) return [value, i + 1];
  }
  return [value * 256 + buf[offset + 8]!, 9];
}

/** The checksum of the write-ahead log: 32-bit words in the log's byte order, two running sums. */
function walChecksum(data: Buffer, bigEndian: boolean, start: [number, number]): [number, number] {
  let [s1, s2] = start;
  for (let i = 0; i + 8 <= data.length; i += 8) {
    const x0 = bigEndian ? data.readUInt32BE(i) : data.readUInt32LE(i);
    const x1 = bigEndian ? data.readUInt32BE(i + 4) : data.readUInt32LE(i + 4);
    s1 = (s1 + x0 + s2) >>> 0;
    s2 = (s2 + x1 + s1) >>> 0;
  }
  return [s1, s2];
}

class PageReader {
  readonly pageSize: number;
  readonly usable: number;
  readonly encoding: BufferEncoding | 'utf16be';
  /** Page number -> the offset of its committed page image in the log. */
  private readonly wal = new Map<number, number>();
  private walFd: number | null = null;

  constructor(
    private readonly fd: number,
    walPath: string,
  ) {
    const header = readAt(fd, 100, 0);
    if (header.length < 100 || header.toString('latin1', 0, 16) !== MAGIC)
      throw new SourceSchemaError('The source database file has no SQLite header.');
    const size = header.readUInt16BE(16);
    this.pageSize = size === 1 ? 65536 : size;
    this.usable = this.pageSize - header[20]!;
    const encoding = header.readUInt32BE(56);
    this.encoding = encoding === 2 ? 'utf16le' : encoding === 3 ? 'utf16be' : 'utf8';
    if (existsSync(walPath)) this.readWal(walPath);
  }

  private readWal(path: string): void {
    const fd = openSync(path, 'r');
    this.walFd = fd;
    const size = fstatSync(fd).size;
    if (size < WAL_HEADER) return;
    const header = readAt(fd, WAL_HEADER, 0);
    const magic = header.readUInt32BE(0);
    if (magic !== WAL_MAGIC_LE && magic !== WAL_MAGIC_BE) return;
    const bigEndian = magic === WAL_MAGIC_BE;
    if (header.readUInt32BE(8) !== this.pageSize) return;
    let sums = walChecksum(header.subarray(0, 24), bigEndian, [0, 0]);
    if (sums[0] !== header.readUInt32BE(24) || sums[1] !== header.readUInt32BE(28)) return;
    const salt1 = header.readUInt32BE(16);
    const salt2 = header.readUInt32BE(20);
    const frame = FRAME_HEADER + this.pageSize;
    const pending = new Map<number, number>();
    for (let offset = WAL_HEADER; offset + frame <= size; offset += frame) {
      const bytes = readAt(fd, frame, offset);
      if (bytes.readUInt32BE(8) !== salt1 || bytes.readUInt32BE(12) !== salt2) break;
      sums = walChecksum(bytes.subarray(0, 8), bigEndian, sums);
      sums = walChecksum(bytes.subarray(FRAME_HEADER), bigEndian, sums);
      if (sums[0] !== bytes.readUInt32BE(16) || sums[1] !== bytes.readUInt32BE(20)) break;
      pending.set(bytes.readUInt32BE(0), offset + FRAME_HEADER);
      if (bytes.readUInt32BE(4) !== 0) {
        for (const [page, at] of pending) this.wal.set(page, at);
        pending.clear();
      }
    }
  }

  page(number: number): Buffer {
    const at = this.wal.get(number);
    const bytes =
      at !== undefined && this.walFd !== null
        ? readAt(this.walFd, this.pageSize, at)
        : readAt(this.fd, this.pageSize, (number - 1) * this.pageSize);
    if (bytes.length !== this.pageSize) throw new SourceSchemaError(`The source database has no page ${number}.`);
    return bytes;
  }

  close(): void {
    if (this.walFd !== null) closeSync(this.walFd);
  }

  /** The rows of the table b-tree at `root`: rowid and column values. */
  *rows(root: number): Generator<{ rowid: number; values: Value[] }> {
    const seen = new Set<number>();
    const stack: Array<[number, number]> = [[root, 0]];
    while (stack.length > 0) {
      const [number, depth] = stack.pop()!;
      if (seen.has(number) || depth > MAX_DEPTH)
        throw new SourceSchemaError('The source schema table has a page loop.');
      seen.add(number);
      const page = this.page(number);
      const at = number === 1 ? 100 : 0;
      const type = page[at]!;
      const cells = page.readUInt16BE(at + 3);
      if (type === 0x05) {
        // An interior page: the child of each cell, then the right-most child.
        const children = [page.readUInt32BE(at + 8)];
        for (let i = 0; i < cells; i++) children.push(page.readUInt32BE(page.readUInt16BE(at + 12 + 2 * i)));
        for (const child of children) stack.push([child, depth + 1]);
      } else if (type === 0x0d) {
        for (let i = 0; i < cells; i++) yield this.cell(page, page.readUInt16BE(at + 8 + 2 * i));
      } else throw new SourceSchemaError(`The source schema has a page of an unexpected type (${type}).`);
    }
  }

  private cell(page: Buffer, offset: number): { rowid: number; values: Value[] } {
    const [payloadSize, a] = varint(page, offset);
    const [rowid, b] = varint(page, offset + a);
    const start = offset + a + b;
    const maxLocal = this.usable - 35;
    let local = payloadSize;
    if (payloadSize > maxLocal) {
      const minLocal = Math.floor(((this.usable - 12) * 32) / 255) - 23;
      const k = minLocal + ((payloadSize - minLocal) % (this.usable - 4));
      local = k <= maxLocal ? k : minLocal;
    }
    const parts = [page.subarray(start, start + local)];
    let remaining = payloadSize - local;
    let next = remaining > 0 ? page.readUInt32BE(start + local) : 0;
    const seen = new Set<number>();
    while (remaining > 0) {
      if (next === 0 || seen.has(next)) throw new SourceSchemaError('The source schema has a broken overflow chain.');
      seen.add(next);
      const overflow = this.page(next);
      const take = Math.min(remaining, this.usable - 4);
      parts.push(overflow.subarray(4, 4 + take));
      remaining -= take;
      next = overflow.readUInt32BE(0);
    }
    return { rowid, values: this.record(Buffer.concat(parts)) };
  }

  private text(bytes: Buffer): string {
    if (this.encoding === 'utf16be') {
      const swapped = Buffer.from(bytes);
      swapped.swap16();
      return swapped.toString('utf16le');
    }
    return bytes.toString(this.encoding);
  }

  private record(payload: Buffer): Value[] {
    const [headerSize, first] = varint(payload, 0);
    const types: number[] = [];
    for (let at = first; at < headerSize;) {
      const [type, n] = varint(payload, at);
      types.push(type);
      at += n;
    }
    const values: Value[] = [];
    let at = headerSize;
    for (const type of types) {
      if (type === 0) values.push(null);
      else if (type >= 1 && type <= 6) {
        const size = [0, 1, 2, 3, 4, 6, 8][type]!;
        values.push(Number(BigInt.asIntN(size * 8, BigInt(`0x${payload.toString('hex', at, at + size) || '0'}`))));
        at += size;
      } else if (type === 7) {
        values.push(payload.readDoubleBE(at));
        at += 8;
      } else if (type === 8 || type === 9) values.push(type - 8);
      else if (type >= 12) {
        const size = Math.floor((type - 12) / 2);
        const bytes = payload.subarray(at, at + size);
        values.push(type % 2 === 0 ? Buffer.from(bytes) : this.text(bytes));
        at += size;
      } else throw new SourceSchemaError('The source schema has a record of an unknown form.');
    }
    return values;
  }
}

/** Reads the schema table and the schema version of the database at `path`. Only reads; never opens it with SQLite. */
export function readSourceSchema(path: string): SourceSchema {
  const fd = openSync(path, 'r');
  try {
    if (fstatSync(fd).size === 0) return { entries: [], version: null };
    const reader = new PageReader(fd, `${path}-wal`);
    try {
      const entries: SchemaEntry[] = [];
      let migrationsRoot = 0;
      for (const { values } of reader.rows(1)) {
        const [type, name, tableName, rootPage, sql] = values;
        if (typeof type !== 'string' || typeof name !== 'string') continue;
        entries.push({
          type,
          name,
          tableName: typeof tableName === 'string' ? tableName : name,
          sql: typeof sql === 'string' ? sql : null,
        });
        if (type === 'table' && name === 'schema_migrations' && typeof rootPage === 'number') migrationsRoot = rootPage;
      }
      let version: number | null = null;
      if (migrationsRoot > 0)
        for (const { rowid, values } of reader.rows(migrationsRoot)) {
          // `version INTEGER PRIMARY KEY` is the rowid: the record holds NULL in its place.
          const value = typeof values[0] === 'number' ? values[0] : rowid;
          version = version === null ? value : Math.max(version, value);
        }
      return { entries, version };
    } finally {
      reader.close();
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * An in-memory database with the tables of `entries`: virtual tables first (they make their own shadow tables), then
 * the other tables. A virtual table whose module this build does not have is returned in `unreadable`.
 */
export function schemaDatabase(entries: readonly SchemaEntry[]): { db: Db; unreadable: string[] } {
  const db = new Database(':memory:') as Db;
  loadSqliteVec(db);
  const tables = entries.filter((e) => e.type === 'table' && e.sql !== null && !e.name.startsWith('sqlite_'));
  const isVirtual = (e: SchemaEntry): boolean => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(e.sql!);
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  const unreadable: string[] = [];
  for (const entry of [...tables.filter(isVirtual), ...tables.filter((e) => !isVirtual(e))]) {
    if (exists.get(entry.name)) continue;
    try {
      db.exec(entry.sql!);
    } catch {
      unreadable.push(entry.name);
    }
  }
  return { db, unreadable: unreadable.sort() };
}

export interface SchemaCoverage {
  version: number | null;
  /** Tables of the source that the current schema does not make (no entry in the column classes). */
  unknownTables: string[];
  /** `table.column` of the source without a class, the columns of unknown tables included. */
  unclassifiedColumns: string[];
  /** Tables whose columns cannot be read (a virtual table of an unknown module, a statement that fails). */
  unreadableTables: string[];
  /** True when the source holds a Brief database (its record table). */
  briefDatabase: boolean;
}

/** Compares the schema of the source database at `path` with the column classes. Only reads the source. */
export function sourceSchemaCoverage(path: string): SchemaCoverage {
  const schema = readSourceSchema(path);
  const { db, unreadable } = schemaDatabase(schema.entries);
  try {
    const tables = schemaTables(db);
    return {
      version: schema.version,
      unknownTables: tables.filter((table) => !Object.hasOwn(COLUMN_CLASSES, table) && !isDerivedTable(table)),
      unclassifiedColumns: unclassifiedColumns(db),
      unreadableTables: unreadable,
      briefDatabase: tables.includes('source_records'),
    };
  } finally {
    db.close();
  }
}
