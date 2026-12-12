import type { Database, SqlJsStatic, SqlValue } from 'sql.js';
import { isOutOfMemory, ReaderError } from './errors';

export type SqlLoader = () => Promise<SqlJsStatic>;

export type Row = Record<string, SqlValue>;

/** Every table the reader queries. */
export const READ_TABLES = [
  'crypto_key_backups',
  'crypto_keys',
  'journey_milestones',
  'journeys',
  'measure_entries',
  'measures',
  'milestone_measures',
  'milestones',
  'photos',
  'recordings',
  'sessions',
  'transcripts',
] as const;

function hasGeneratedColumn(db: Database, table: string): boolean {
  const [info] = db.exec(`PRAGMA table_xinfo("${table.replaceAll('"', '""')}")`);
  if (!info) return false;
  const hidden = info.columns.indexOf('hidden');
  return info.values.some((column) => Number(column[hidden]) !== 0);
}

function refuseAllButPlainTables(db: Database): void {
  const names = READ_TABLES.map((name) => `'${name}'`).join(', ');
  const [found] = db.exec(
    `SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'view') AND lower(name) IN (${names})`,
  );
  for (const [type, name, sql] of found?.values ?? []) {
    const virtual = /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(String(sql ?? ''));
    if (type !== 'table' || virtual || hasGeneratedColumn(db, String(name))) {
      throw new ReaderError('damaged', 'A table the reader reads isn’t a plain table.');
    }
  }
}

export class BackupDatabase {
  private readonly db: Database;

  private constructor(db: Database) {
    this.db = db;
  }

  static async open(loadSql: SqlLoader, bytes: Uint8Array): Promise<BackupDatabase> {
    const SQL = await loadSql();
    let db: Database | undefined;
    try {
      db = new SQL.Database(bytes);
      db.exec('SELECT count(*) FROM sqlite_master');
      db.exec('PRAGMA trusted_schema = OFF');
      refuseAllButPlainTables(db);
    } catch (error) {
      db?.close();
      if (error instanceof ReaderError) throw error;
      if (isOutOfMemory(error)) throw new ReaderError('out-of-memory', String(error));
      throw new ReaderError('damaged', `The database did not open: ${String(error)}`);
    }
    return new BackupDatabase(db);
  }

  all(sql: string, params: SqlValue[] = []): Row[] {
    const statement = this.db.prepare(sql);
    try {
      statement.bind(params);
      const rows: Row[] = [];
      while (statement.step()) rows.push(statement.getAsObject());
      return rows;
    } finally {
      statement.free();
    }
  }

  close(): void {
    this.db.close();
  }
}

/** SQLite's own words for a table or column this reader doesn't know: a backup newer than the reader. */
export function isNewerSchema(error: unknown): boolean {
  return /no such (table|column)/i.test(error instanceof Error ? error.message : String(error));
}

export function asString(value: SqlValue | undefined): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : String(value);
}

export function asNumber(value: SqlValue | undefined): number | null {
  if (value === null || value === undefined) return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

export function asBytes(value: SqlValue | undefined): Uint8Array | null {
  return value instanceof Uint8Array ? value : null;
}
