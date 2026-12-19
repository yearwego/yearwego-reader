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
  'milestone_measure_goals',
  'milestone_measures',
  'milestones',
  'photos',
  'recordings',
  'routine_step_goals',
  'routine_steps',
  'sessions',
  'transcripts',
] as const;

export type ReadTable = (typeof READ_TABLES)[number];

/** Every other table a backup has, and why its rows aren't in the Logbook (spec §10.1). */
export const SKIPPED_TABLES: Readonly<Record<string, string>> = {
  __drizzle_migrations: 'the version of the app’s schema',
  schema_meta: 'the version of the app’s schema',
  flows: 'the app’s own list of kinds of session',
  statuses: 'the app’s own list of statuses',
  recording_types: 'the app’s own list of kinds of recording',
  backups: 'when backups were made',
  restores: 'when backups were restored',
  sprints: 'timer rounds in test builds',
};

/** Every sealed column the reader opens. */
export const READ_SEALED_COLUMNS: Readonly<Partial<Record<ReadTable, readonly string[]>>> = {
  crypto_key_backups: ['encrypted_key'],
  crypto_keys: ['encrypted_key'],
  journeys: ['encrypted_name'],
  measure_entries: ['encrypted_note', 'encrypted_value'],
  measures: ['encrypted_name', 'encrypted_unit_label'],
  milestone_measure_goals: ['encrypted_target'],
  milestone_measures: ['encrypted_baseline', 'encrypted_target_total'],
  routine_step_goals: ['encrypted_name', 'encrypted_target'],
  routine_steps: ['encrypted_target'],
  transcripts: ['encrypted_text'],
};

/** Columns left closed, and why. */
export const SKIPPED_COLUMNS: Readonly<Record<string, string>> = {
  'journeys.encrypted_cover_scene': 'the name of a drawing in the app',
  'crypto_key_backups.hint': 'about the passphrase, so it stays out of a file of plain text',
};

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

function hasGeneratedColumn(db: Database, table: string): boolean {
  const [info] = db.exec(`PRAGMA table_xinfo(${quoted(table)})`);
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

  has(table: ReadTable): boolean {
    return this.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [table]).length > 0;
  }

  /** As `all`, for a query of a table that backups from before it don't have: no rows then (spec §10.5). */
  allIfTable(table: ReadTable, sql: string): Row[] {
    return this.has(table) ? this.all(sql) : [];
  }

  /** Whether it holds rows or sealed values this reader has no name for: it is from a newer app. */
  holdsMore(): boolean {
    const tables = this.all(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!'",
    );
    return tables.some((row) => {
      const table = asString(row.name) ?? '';
      const isRead = (READ_TABLES as readonly string[]).includes(table);
      if (!isRead && !(table in SKIPPED_TABLES)) return this.hasRow(table);
      const opened = READ_SEALED_COLUMNS[table as ReadTable] ?? [];
      return this.all(`PRAGMA table_info(${quoted(table)})`)
        .map((column) => asString(column.name) ?? '')
        .filter((column) => column.startsWith('encrypted_') && !opened.includes(column))
        .filter((column) => !(`${table}.${column}` in SKIPPED_COLUMNS))
        .some((column) => this.hasRow(table, `WHERE ${quoted(column)} IS NOT NULL`));
    });
  }

  private hasRow(table: string, where = ''): boolean {
    try {
      return this.all(`SELECT 1 AS one FROM ${quoted(table)} ${where} LIMIT 1`).length > 0;
    } catch {
      return true;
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
