import { beforeAll, describe, expect, it } from 'vitest';
import vectors from '../spec/vectors.json';
import { countLine, readCounts, type Count } from '../src/core/counts';
import { ready } from '../src/core/crypto';
import type { BackupDatabase } from '../src/core/database';
import type { KeyRing } from '../src/core/keys';

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'hex'));
const { count } = vectors;

function countWith(entryColumns: Record<string, unknown>, linkColumns: Record<string, unknown> = {}) {
  const tables: [string, Record<string, unknown>][] = [
    ['SELECT id, crypto_key_id FROM measures', { id: count.measure_id, crypto_key_id: 'key' }],
    [
      'SELECT * FROM measure_entries',
      {
        id: count.measure_entry_id,
        measure_id: count.measure_id,
        encrypted_value: bytes(count.value.packed_hex),
        day: '2026-12-09',
        session_id: null,
        created_at: 0,
        ...entryColumns,
      },
    ],
    [
      'SELECT mm.*',
      {
        id: count.milestone_measure_id,
        milestone_id: 'milestone',
        measure_id: count.measure_id,
        aggregation: 'latest',
        encrypted_name: bytes(count.name.packed_hex),
        format: 'time',
        crypto_key_id: 'key',
        ...linkColumns,
      },
    ],
  ];
  const db = {
    all: (sql: string) => tables.filter(([start]) => sql.startsWith(start)).map(([, row]) => row),
  } as unknown as BackupDatabase;
  const keys = { dataKey: () => bytes(count.dek_hex) } as unknown as KeyRing;
  const milestone = { id: 'milestone', createdAt: Date.UTC(2026, 10, 1), reachedAt: null };
  return readCounts(db, keys, [milestone], Date.UTC(2026, 11, 20)).get('milestone')![0]!;
}

describe('the note beside a number (spec §10.6)', () => {
  beforeAll(ready);

  it('opens with its entry', () => {
    const read = countWith({ encrypted_note: bytes(count.note.packed_hex) });
    expect(read.entries[0]!.note).toBe(count.note.text);
    expect(read.unreadable).toBe(false);
  });

  it('is empty in a database from before notes', () => {
    const read = countWith({});
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]!.note).toBeNull();
    expect(read.unreadable).toBe(false);
  });

  it('marks the count, and keeps the number, when it doesn’t open', () => {
    const read = countWith({ encrypted_note: bytes(count.value.packed_hex) });
    expect(read.entries[0]!.value).toBe(588000);
    expect(read.unreadable).toBe(true);
  });
});

describe('a goal for each week or month (spec §10.6)', () => {
  beforeAll(ready);

  const goal = { encrypted_target_total: bytes(count.target_total.packed_hex), aggregation: 'sum' };

  it('says what the goal is for', () => {
    const read = countWith({}, { ...goal, goal_period: 'month' });
    expect(read.goalEach).toBe('month');
    expect(countLine(read)).toBe('Mile time · 10m so far · goal 8m each month');
  });

  it('is in all without one, in a database from before them, and for Check it', () => {
    expect(countWith({}, { ...goal, goal_period: null }).goalEach).toBeNull();
    expect(countLine(countWith({}, goal))).toBe('Mile time · 10m so far · goal 8m');
    expect(countWith({}, { ...goal, aggregation: 'latest', goal_period: 'month' }).goalEach).toBeNull();
  });
});

describe('a count that didn’t all open', () => {
  const books: Count = {
    name: 'Books',
    kind: 'add',
    format: 'number',
    unit: null,
    unitLabel: null,
    goal: null,
    goalEach: null,
    baseline: null,
    baselineDay: null,
    entries: [{ day: '2026-12-09', value: 3, fromCheckIn: false, note: null }],
    total: 3,
    start: null,
    unreadable: false,
  };

  it('says when some of a count couldn’t be read', () => {
    expect(countLine(books)).toBe('Books · 3 so far');
    expect(countLine({ ...books, unreadable: true })).toBe('Books · 3 so far · some of it couldn’t be read');
  });

  it('shows no total when nothing of a count opened', () => {
    const none = { ...books, name: null, entries: [], total: null, unreadable: true };
    expect(countLine(none)).toBe('A count that couldn’t be read · some of it couldn’t be read');
    expect(countLine({ ...none, kind: 'check' })).toBe('A count that couldn’t be read · some of it couldn’t be read');
  });
});
