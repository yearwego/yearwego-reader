import { beforeAll, describe, expect, it } from 'vitest';
import vectors from '../spec/vectors.json';
import { countLine, countTotal, countValue, entryValue, pastGoalLine, routineLines } from '../src/core/count-words';
import { readCounts, readMilestoneCounts, type Count, type MilestoneCount, type PastGoal } from '../src/core/counts';
import { ready } from '../src/core/crypto';
import type { BackupDatabase } from '../src/core/database';
import type { KeyRing } from '../src/core/keys';

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'hex'));
const { count } = vectors;

const DAY = { id: 'milestone', createdAt: Date.UTC(2026, 10, 1), reachedAt: null };

/** The count of the vectors, its tables' rows changed by `columns`. */
function tablesWith(columns: { entry?: object; link?: object; measure?: object } = {}) {
  const tables: Record<string, object[]> = {
    measures: [
      {
        id: count.measure_id,
        crypto_key_id: 'key',
        encrypted_name: bytes(count.name.packed_hex),
        format: 'time',
        ...columns.measure,
      },
    ],
    measure_entries: [
      {
        id: count.measure_entry_id,
        measure_id: count.measure_id,
        encrypted_value: bytes(count.value.packed_hex),
        day: '2026-12-09',
        session_id: null,
        created_at: 0,
        ...columns.entry,
      },
    ],
    milestone_measures: [
      {
        id: count.milestone_measure_id,
        milestone_id: 'milestone',
        measure_id: count.measure_id,
        aggregation: 'latest',
        ...columns.link,
      },
    ],
  };
  const all = (sql: string) => tables[/FROM (\w+)/.exec(sql)![1]!] ?? [];
  const db = { all, allIfTable: (_table: string, sql: string) => all(sql) } as unknown as BackupDatabase;
  const keys = { dataKey: (id: string) => (id === 'key' ? bytes(count.dek_hex) : null) } as unknown as KeyRing;
  return { db, counts: readCounts(db, keys) };
}

function countWith(entry: object, link: object = {}) {
  const { db, counts } = tablesWith({ entry, link });
  return readMilestoneCounts(db, counts, [DAY], Date.UTC(2026, 11, 20)).get('milestone')![0]!;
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
    expect(read.entries[0]!.noteUnreadable).toBe(true);
    expect(read.unreadable).toBe(true);
  });
});

describe('a count on its own (spec §10.6)', () => {
  beforeAll(ready);

  const only = (columns: Parameters<typeof tablesWith>[0]) => tablesWith(columns).counts.byId.get(count.measure_id)!;

  it('takes Add it or Check it from its milestone, else from its format', () => {
    expect(only({}).kind).toBe('check');
    expect(only({ link: { aggregation: 'sum' } }).kind).toBe('add');
    const loose = { link: { measure_id: 'another' } };
    expect(only(loose).kind).toBe('check');
    expect(only({ ...loose, measure: { format: 'number' } }).kind).toBe('add');
  });

  it('keeps the day of a number that doesn’t open', () => {
    const read = only({ entry: { encrypted_value: bytes(count.note.packed_hex) } });
    expect(read.entries).toMatchObject([{ day: '2026-12-09', value: null }]);
    expect(read.total).toBeNull();
    expect(countTotal(read)).toBe('Couldn’t be read');
    expect(entryValue(read, read.entries[0]!)).toBe('Couldn’t be read');
  });

  it('keeps a number whose count isn’t in the backup', () => {
    const { counts } = tablesWith({ entry: { measure_id: 'gone' } });
    expect(counts.byId.get('gone')).toMatchObject({ name: null, entries: [{ day: '2026-12-09', value: null }] });
    expect(countTotal(counts.byId.get(count.measure_id)!)).toBe('No numbers yet');
  });
});

describe('the words for a count', () => {
  const add = { kind: 'add', format: 'number', unit: null, unitLabel: 'pages' } as const;
  const past = (changes: Partial<PastGoal>): PastGoal => ({
    from: null,
    until: '2026-12-05',
    name: null,
    nameUnreadable: false,
    goal: 10,
    goalEach: 'day',
    goalUnreadable: false,
    ...changes,
  });
  const line = (changes: Partial<PastGoal>, shape: Parameters<typeof pastGoalLine>[0] = add) =>
    pastGoalLine(shape, past(changes), (day) => day);

  it('says when a past goal ended, and the name it had', () => {
    expect(line({ name: 'Read' })).toBe('Before 2026-12-05: “Read”, 10 pages each day');
    expect(line({ from: '2026-12-02' })).toBe('2026-12-02 to 2026-12-04: 10 pages each day');
    expect(line({ from: '2026-12-04' })).toBe('2026-12-04: 10 pages each day');
    expect(line({ goal: null })).toBe('Before 2026-12-05: no goal');
    expect(line({ goal: null, goalUnreadable: true })).toBe('Before 2026-12-05: goal couldn’t be read');
    expect(line({ goal: 1 }, { ...add, unitLabel: null })).toBe('Before 2026-12-05: once each day');
    expect(line({ goal: 2, goalEach: 'month' }, { ...add, unitLabel: null })).toBe('Before 2026-12-05: goal 2 each month');
    expect(line({ goalEach: null })).toBe('Before 2026-12-05: goal 10 pages');
  });

  it('says one page, and a correction below nothing', () => {
    expect(countValue(add, 1)).toBe('1 page');
    expect(countValue({ ...add, format: 'time' }, -5 * 60_000)).toBe('−5m');
    expect(entryValue(add, { day: '', value: -3, fromCheckIn: false, note: null, noteUnreadable: false })).toBe('-3 pages');
  });

  it('says where a count is in the routine, or was', () => {
    const water = { ...add, unitLabel: null, inRoutine: false, routineGoals: [past({ until: '2026-11-30', goal: 8 })] } as unknown as Count;
    expect(routineLines(water, (day) => day)).toEqual(['In your daily routine before 2026-11-30, goal 8 each day']);
    expect(routineLines({ ...water, inRoutine: true }, (day) => day)).toEqual(['In your daily routine']);
    expect(routineLines({ ...water, routineGoals: [] }, (day) => day)).toEqual([]);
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
  const books: MilestoneCount = {
    countId: 'books',
    name: 'Books',
    kind: 'add',
    format: 'number',
    unit: null,
    unitLabel: null,
    goal: null,
    goalUnreadable: false,
    goalEach: null,
    pastGoals: [],
    baseline: null,
    baselineUnreadable: false,
    baselineDay: null,
    from: '2026-12-01',
    to: null,
    entries: [{ day: '2026-12-09', value: 3, fromCheckIn: false, note: null, noteUnreadable: false }],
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
