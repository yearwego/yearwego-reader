import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  byDate,
  countLine,
  countTotal,
  dailyGoal,
  dayStepValue,
  HOLDS_MORE,
  openBackup,
  pastGoalLine,
  routineLines,
  stepName,
  unlockBackup,
  unsealArchive,
  type OpenedBackup,
  type RoutineStep,
  type UnsealedArchive,
} from '../src/core';
import { dayWithYear, longDay, shortDay } from '../src/core/clock';
import { ready } from '../src/core/crypto';
import {
  BackupDatabase,
  READ_SEALED_COLUMNS,
  READ_TABLES,
  SKIPPED_COLUMNS,
  SKIPPED_TABLES,
  type ReadTable,
} from '../src/core/database';
import {
  exported,
  fixture,
  GOLDEN,
  GOLDEN_ANDROID,
  GOLDEN_COUNTS,
  GOLDEN_PHOTOS,
  GOLDEN_ROUTINE,
  innerFiles,
  loadSql,
  resealWith,
  withDatabase,
} from './helpers';

const PASSPHRASE = 'test';
const asWritten = (day: string) => day;

const SISTER = 'I want to call my sister every week.';
const DINNER = 'I want to have friends over for dinner every month.';
const HALF_MARATHON = 'I want to run a half marathon this spring and cross the finish line.';

/** Every number the golden archive's seed entered: count, day, as shown, and its note. */
const NUMBERS: [string, string, string, string?][] = [
  ['Pages read', '2026-12-01', '+11 pages'],
  ['Pages read', '2026-12-04', '+10 pages'],
  ['Pages read', '2026-12-05', '+8 pages', 'Before work.'],
  ['Pages read', '2026-12-05', '+12 pages'],
  ['Pages read', '2026-12-06', '+22 pages', 'Finished part two on the train.'],
  ['Stretch', '2026-12-05', '+1'],
  ['Stretch', '2026-12-06', '+1'],
  ['Time outside', '2026-12-06', '+35m'],
  ['Plank', '2026-12-05', '0:45'],
  ['Plank', '2026-12-06', '1:02'],
  ['Plank', '2026-12-06', '0:50'],
  ['Push-ups', '2026-12-06', '+30'],
  ['Miles run', '2026-08-30', '+1 mi'],
  ['Miles run', '2026-09-20', '+2 mi'],
  ['Miles run', '2026-10-26', '+3 mi'],
  ['Miles run', '2026-10-28', '+4.5 mi'],
  ['Miles run', '2026-12-06', '+4 mi', 'Cold, but my legs felt good.'],
  ['Mile time', '2026-10-01', '11:22'],
  ['Mile time', '2026-10-26', '10:18'],
  ['Dinners', '2026-11-14', '+1', 'Tacos for six.'],
  ['Dinners', '2026-11-28', '+1'],
  ['Dinners', '2026-12-05', '+1'],
  ['Glasses of water', '2026-11-28', '+7'],
  ['Glasses of water', '2026-11-29', '+8', 'Took a bottle to work.'],
];

async function openChanged(archive: UnsealedArchive, name: string, statements: string): Promise<OpenedBackup> {
  const changed = await withDatabase(name, archive, (run) => run(statements));
  return unlockBackup(await unsealArchive([changed], PASSPHRASE), { loadSql });
}

async function saved(backup: OpenedBackup) {
  const files = await exported(backup);
  const text = (name: string) => new TextDecoder().decode(files[name]);
  return { markdown: text('logbook.md'), json: JSON.parse(text('logbook.json')) };
}

async function databaseOf(archive: UnsealedArchive): Promise<BackupDatabase> {
  const files = await innerFiles(archive);
  const path = Object.keys(files).find((name) => name.endsWith('.yearwego.backup.db'))!;
  return BackupDatabase.open(loadSql, files[path]!);
}

const stepWords = (step: RoutineStep) =>
  step.kind === 'count'
    ? `${step.count.name}: ${dailyGoal(step.count, step)}`
    : stepName({ step, name: step.kind === 'milestone' ? step.milestone.entry.text : null });

describe('a golden archive with a daily routine (spec §10.7)', () => {
  let archive: UnsealedArchive;
  let backup: OpenedBackup;
  let markdown: string;
  let json: Awaited<ReturnType<typeof saved>>['json'];

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN_ROUTINE)], PASSPHRASE);
    backup = await unlockBackup(archive, { loadSql });
    ({ markdown, json } = await saved(backup));
  });

  afterAll(() => backup.close());

  it('opens whole, with nothing left to name', () => {
    expect(backup.integrity.problems).toEqual([]);
    expect(backup.couldNotOpen).toEqual([]);
    expect(backup.holdsMore).toBe(false);
    expect(markdown).not.toContain('couldn’t');
    expect(json).toMatchObject({ version: 2, couldNotOpen: [], holdsMore: false });
  });

  it('lists the steps in order, with their goals', () => {
    const steps = [
      'Pages read: 20 pages each day',
      'Stretch: once each day',
      SISTER,
      'Time outside: no goal',
      'Plank: 1:00 each day',
      'Push-ups: 30 each day',
    ];
    expect(backup.routine.map(stepWords)).toEqual(steps);
    expect(markdown).toContain(
      [
        '1. Pages read: 20 pages each day',
        '   - Dec 2, 2026 to Dec 4, 2026: “Read”, 15 pages each day',
        '   - Before Dec 2, 2026: “Read”, 10 pages each day',
        '2. Stretch: once each day',
        `3. Milestone: ${SISTER}`,
      ].join('\n'),
    );
    expect(json.dailyRoutine.steps.map((step: { kind: string; name: string }) => [step.kind, step.name])).toEqual([
      ['count', 'Pages read'],
      ['count', 'Stretch'],
      ['milestone', SISTER],
      ['count', 'Time outside'],
      ['count', 'Plank'],
      ['count', 'Push-ups'],
    ]);
    expect(json.dailyRoutine.steps[0].pastGoals).toMatchObject([
      { from: null, until: '2026-12-02', name: 'Read', goal: 10 },
      { from: '2026-12-02', until: '2026-12-05', name: 'Read', goal: 15 },
    ]);
  });

  it('lists each day with a number, with the goals and names of that day', () => {
    const shown = backup.routineDays.map((day) => [
      day.day,
      day.done,
      day.steps.map((each) => `${each.done ? '✓ ' : ''}${[stepName(each), dayStepValue(each)].filter(Boolean).join(' ')}`),
    ]);
    const nothing = ['Stretch', SISTER, 'Time outside', 'Plank', 'Push-ups'];
    expect(shown).toEqual([
      [
        '2026-12-06',
        5,
        ['✓ Pages read 22/20 pages', '✓ Stretch', SISTER, '✓ Time outside 35m', '✓ Plank 1:02/1:00', '✓ Push-ups 30/30'],
      ],
      [
        '2026-12-05',
        3,
        ['✓ Pages read 20/20 pages', '✓ Stretch', `✓ ${SISTER}`, 'Time outside', 'Plank 0:45/1:00', 'Push-ups'],
      ],
      ['2026-12-04', 0, ['Read 10/15 pages', ...nothing]],
      ['2026-12-01', 1, ['✓ Read 11/10 pages', ...nothing]],
    ]);
    expect(json.dailyRoutine.days.map((day: { date: string; done: number }) => [day.date, day.done])).toEqual(
      shown.map(([day, done]) => [day, done]),
    );
    expect(markdown).toContain(`**Daily routine** 3 of 6 done\n\n- [x] Pages read: 20/20 pages\n- [x] Stretch\n- [x] ${SISTER}`);
  });

  it('writes a date once when the routine and an entry share it', () => {
    const dates = byDate(backup);
    expect(dates.map(({ day, routine, days }) => [day, routine !== null, days.length])).toEqual([
      ['2026-12-06', true, 1],
      ['2026-12-05', true, 1],
      ['2026-12-04', true, 0],
      ['2026-12-01', true, 0],
      ['2026-10-29', false, 1],
      ['2026-10-28', false, 1],
      ['2026-10-27', false, 1],
      ['2026-10-26', false, 1],
    ]);
    expect(markdown.match(/^### Sunday, December 6, 2026$/gm)).toHaveLength(1);
  });

  it('lists every number once, with its day and its note', () => {
    const listed = markdown.slice(markdown.indexOf('## Counts\n'), markdown.indexOf('## Journeys\n'));
    for (const [name, day, shown, note] of NUMBERS) {
      const section = listed.split('### ').find((each) => each.startsWith(`${name}\n`))!;
      const line = section.split('\n').filter((each) => each.startsWith(`- ${day}: ${shown},`));
      expect(line, `${name} ${day} ${shown}`).toHaveLength(1);
      if (note) expect(line[0]).toContain(note);
    }
    expect(markdown.match(/^ *- \d{4}-\d{2}-\d{2}: /gm)).toHaveLength(NUMBERS.length);

    const inJson = json.counts.flatMap((count: { name: string; entries: { day: string; shown: string; note: string }[] }) =>
      count.entries.map((entry) => [count.name, entry.day, entry.shown, ...(entry.note ? [entry.note] : [])]),
    );
    expect(inJson).toEqual(NUMBERS);
    expect(json.whereYoureHeaded.flatMap((aim: { counts: object[] }) => aim.counts).some((count: object) => 'entries' in count)).toBe(false);
  });

  it('totals each count, and says where it is in the routine', () => {
    expect(backup.counts.map((count) => [count.name, countTotal(count), ...routineLines(count, asWritten)])).toEqual([
      ['Pages read', '63 pages in all', 'In your daily routine'],
      ['Stretch', '2 in all', 'In your daily routine'],
      ['Time outside', '35m in all', 'In your daily routine'],
      ['Plank', '0:50 latest', 'In your daily routine'],
      ['Push-ups', '30 in all', 'In your daily routine'],
      ['Miles run', '14.5 mi in all'],
      ['Mile time', '10:18 latest'],
      ['Dinners', '3 in all'],
      ['Glasses of water', '15 in all', 'In your daily routine before 2026-11-30, goal 8 each day'],
    ]);
  });

  it('shows what each milestone aims for, and its counts’ past goals', () => {
    const [current, sister, dinner, fiveK] = backup.aims;
    expect(current!.entry.text).toBe(HALF_MARATHON);
    expect(current!.ongoingAt).toBeNull();
    expect(backup.clock.day(current!.aimFor!)).toBe('2027-03-31');
    expect([sister!.ongoingAt, dinner!.ongoingAt]).not.toContain(null);
    expect(dinner!.counts.map(countLine)).toEqual(['Dinners · 3 so far · goal 1 each month']);
    expect(dinner!.counts[0]!.pastGoals.map((past) => pastGoalLine(dinner!.counts[0]!, past, asWritten))).toEqual([
      'Before 2026-12-01: goal 2 each month',
    ]);
    expect(fiveK!.counts.map(countLine)).toEqual(['Miles run · 2 mi so far']);
    expect(markdown).toContain('; aim for Wednesday, March 31, 2027.');
    expect(markdown).toContain('- Dinners · 3 so far · goal 1 each month\n  - Before Dec 1, 2026: goal 2 each month');
    expect(json.whereYoureHeaded[0]).toMatchObject({ aimFor: '2027-03-31', ongoingAt: null });
    expect(json.whereYoureHeaded[2].ongoingAt).not.toBeNull();
    expect(json.whereYoureHeaded[2].counts[0].pastGoals).toMatchObject([{ until: '2026-12-01', goal: 2, goalEach: 'month' }]);
  });

  it('names the milestone each day worked on', () => {
    expect(markdown).toContain(`Running · ${HALF_MARATHON}\n\n**Today, I’ll…** (typed)\n\n> Today, I’ll run four easy miles`);
    const aims = new Map(json.whereYoureHeaded.map((aim: { id: string; entry: { text: string } }) => [aim.id, aim.entry.text]));
    const days = json.days.map((day: { date: string; milestone: string | null }) => [day.date, aims.get(day.milestone) ?? null]);
    expect(days.slice(0, 2)).toEqual([
      ['2026-12-06', HALF_MARATHON],
      ['2026-12-05', SISTER],
    ]);
    expect(days.slice(2, 5).every(([, aim]: [string, string | null]) => aim === null)).toBe(true);
    expect(backup.aims.map((aim) => aim.entry.text)).toContain(DINNER);
  });

  it('reads a Check it step with no goal from its newest number', async () => {
    const opened = await openChanged(archive, GOLDEN_ROUTINE, 'UPDATE routine_steps SET encrypted_target = NULL');
    const plank = opened.routineDays[0]!.steps[4]!;
    expect([plank.value, plank.done, dayStepValue(plank)]).toEqual([50_000, true, '0:50']);
    opened.close();
  });
});

describe('anything that doesn’t open', () => {
  let archive: UnsealedArchive;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN_ROUTINE)], PASSPHRASE);
  });

  const shown = (backup: OpenedBackup) => backup.couldNotOpen.map((each) => each.shown);
  const swap = (table: string, column: string, where: string) =>
    `UPDATE ${table} SET ${column} = randomblob(80) WHERE ${where};`;
  const oneOf = (day: string, isNoted: boolean) =>
    `id IN (SELECT e.id FROM measure_entries e JOIN routine_steps r ON r.measure_id = e.measure_id
            WHERE r.position = 0 AND e.day = '${day}' AND (e.encrypted_note IS NOT NULL) = ${isNoted ? 1 : 0})`;

  it('keeps a number’s row and its day, and names it on the page and in the download', async () => {
    const opened = await openChanged(
      archive,
      GOLDEN_ROUTINE,
      swap('measure_entries', 'encrypted_value', oneOf('2026-12-04', false)) +
        swap('measure_entries', 'encrypted_value', oneOf('2026-12-05', false)) +
        swap('measure_entries', 'encrypted_note', oneOf('2026-12-06', true)),
    );
    expect(shown(opened)).toEqual(['2 numbers in Pages read', '1 note in Pages read']);
    const [sixth, fifth, fourth] = opened.routineDays.map((day) => day.steps[0]!);
    expect([sixth, fifth, fourth].map((step) => [dayStepValue(step!), step!.done])).toEqual([
      ['22/20 pages', true],
      ['8/20 pages, some couldn’t be read', false],
      ['couldn’t be read', false],
    ]);
    const { markdown, json } = await saved(opened);
    expect(markdown).toContain('- 2026-12-04: couldn’t be read, added by hand');
    expect(markdown).toContain('- 2026-12-06: +22 pages, added by hand. Its note couldn’t be read');
    expect(markdown).toContain('## What couldn’t be opened\n\n- 2 numbers in Pages read\n- 1 note in Pages read\n');
    expect(json.couldNotOpen).toEqual([
      { what: 'number', where: 'Pages read', howMany: 2, shown: '2 numbers in Pages read' },
      { what: 'note', where: 'Pages read', howMany: 1, shown: '1 note in Pages read' },
    ]);
    opened.close();
  });

  it('names a goal that doesn’t open, and never reads it as no goal', async () => {
    const opened = await openChanged(
      archive,
      GOLDEN_ROUTINE,
      swap('routine_steps', 'encrypted_target', 'position = 0') +
        swap('routine_step_goals', 'encrypted_target', `until_day = '2026-12-02'`) +
        swap('routine_step_goals', 'encrypted_name', `until_day = '2026-12-02'`) +
        swap('milestone_measure_goals', 'encrypted_target', '1'),
    );
    expect(shown(opened)).toEqual(['2 goals in Pages read', '1 earlier name in Pages read', '1 goal in Dinners']);
    const steps = opened.routineDays.map((day) => day.steps[0]!);
    expect(steps.map((step) => [dayStepValue(step), step.done])).toEqual([
      ['22 pages, goal couldn’t be read', false],
      ['20 pages, goal couldn’t be read', false],
      ['10/15 pages', false],
      ['11 pages, goal couldn’t be read', false],
    ]);
    const { markdown } = await saved(opened);
    expect(markdown).toContain('1. Pages read: goal couldn’t be read');
    expect(markdown).toContain('- Before Dec 1, 2026: goal couldn’t be read');
    opened.close();
  });

  it('names words, journeys, counts, units, and starting numbers that don’t open', async () => {
    const opened = await openChanged(
      archive,
      GOLDEN_ROUTINE,
      swap('transcripts', 'encrypted_text', `id = (SELECT min(id) FROM transcripts)`) +
        swap('journeys', 'encrypted_name', '1') +
        swap('measures', 'encrypted_unit_label', 'encrypted_unit_label IS NOT NULL') +
        swap('measures', 'encrypted_name', `id IN (SELECT measure_id FROM routine_steps WHERE position = 1)`) +
        swap('milestone_measures', 'encrypted_baseline', 'encrypted_baseline IS NOT NULL'),
    );
    expect(shown(opened)).toEqual([
      'The words of 1 entry',
      'The names of 3 journeys',
      'A count’s name',
      '1 unit in Pages read',
      '1 starting number in Miles run',
      '1 starting number in Mile time',
    ]);
    const { markdown } = await saved(opened);
    for (const each of shown(opened)) expect(markdown).toContain(`- ${each}`);
    opened.close();
  });

  it('names a step whose count isn’t in the backup', async () => {
    const opened = await openChanged(
      archive,
      GOLDEN_ROUTINE,
      `PRAGMA foreign_keys = OFF; UPDATE routine_steps SET measure_id = 'gone' WHERE position = 3`,
    );
    expect(shown(opened)).toEqual(['A step of your daily routine']);
    expect(opened.routine[3]!.kind).toBe('unknown');
    expect((await saved(opened)).markdown).toContain('4. A step that couldn’t be read');
    opened.close();
  });

  it('names a recording that isn’t in the backup, and lists one that has no words either', async () => {
    const missing = await resealWith(GOLDEN_ROUTINE, archive, (inner) => {
      for (const path of Object.keys(inner)) if (path.startsWith('recordings/')) delete inner[path];
    });
    const opened = await openBackup([missing], PASSPHRASE, { loadSql });
    const spoken = archive.manifest ? [...archive.entries.keys()].filter((path) => path.startsWith('recordings/')) : [];
    expect(shown(opened)).toEqual([`${spoken.length} recordings`]);
    opened.close();

    const extraTake = await openChanged(
      archive,
      GOLDEN_ROUTINE,
      `UPDATE recordings SET recording_type_id = 'other', src = 'gone.aac.encrypted'
       WHERE id NOT IN (SELECT recording_id FROM transcripts) AND src IS NOT NULL`,
    );
    expect(extraTake.extras).toHaveLength(1);
    expect(shown(extraTake)).toEqual(['1 recording']);
    extraTake.close();
  });

  it('names a recording the download couldn’t save', async () => {
    const damaged = await resealWith(GOLDEN_ROUTINE, archive, (inner) => {
      const path = Object.keys(inner).find((name) => name.startsWith('recordings/'))!;
      inner[path] = new Uint8Array(inner[path]!.length);
    });
    const opened = await openBackup([damaged], PASSPHRASE, { loadSql });
    expect((await saved(opened)).json.couldNotOpen).toMatchObject([{ what: 'recording', howMany: 1 }]);
    opened.close();
  });
});

describe('nothing is left out without a word', () => {
  let archive: UnsealedArchive;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN_ROUTINE)], PASSPHRASE);
  });

  it('reads every table the newest archive has, or lists it as skipped with a reason', async () => {
    const db = await databaseOf(archive);
    const tables = db
      .all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .map((row) => String(row.name));
    expect(tables.sort()).toEqual([...READ_TABLES, ...Object.keys(SKIPPED_TABLES)].sort());

    const sealed = tables.flatMap((table) =>
      db
        .all(`PRAGMA table_info("${table}")`)
        .map((column) => String(column.name))
        .filter((column) => column.startsWith('encrypted_'))
        .map((column) => `${table}.${column}`),
    );
    const opened = Object.entries(READ_SEALED_COLUMNS).flatMap(([table, columns]) =>
      columns.map((column) => `${table}.${column}`),
    );
    const skipped = Object.keys(SKIPPED_COLUMNS).filter((column) => column.includes('.encrypted_'));
    expect(sealed.sort()).toEqual([...opened, ...skipped].sort());
    expect([...Object.values(SKIPPED_TABLES), ...Object.values(SKIPPED_COLUMNS)].every(Boolean)).toBe(true);
    db.close();
  });

  it.each([
    ['a table', 'CREATE TABLE dreams (id TEXT, encrypted_words BLOB);', `INSERT INTO dreams VALUES ('one', x'00')`],
    ['a sealed column', 'ALTER TABLE measures ADD COLUMN encrypted_color BLOB;', `UPDATE measures SET encrypted_color = x'00'`],
  ])('opens a backup with %s it has no name for, and says so once it holds something', async (_what, add, fill) => {
    const empty = await openChanged(archive, GOLDEN_ROUTINE, add);
    expect(empty.holdsMore).toBe(false);
    empty.close();

    const opened = await openChanged(archive, GOLDEN_ROUTINE, add + fill);
    expect(opened.holdsMore).toBe(true);
    expect(opened.routine).toHaveLength(6);
    const { markdown, json } = await saved(opened);
    expect(markdown).toContain(`## What couldn’t be opened\n\n${HOLDS_MORE}`);
    expect(json.holdsMore).toBe(true);
    opened.close();
  });
});

describe('a backup from before the routine kept its past goals (spec §10.5)', () => {
  beforeAll(ready);

  it.each([GOLDEN, GOLDEN_COUNTS, GOLDEN_PHOTOS, GOLDEN_ANDROID])('opens %s whole', async (name) => {
    const archive = await unsealArchive([fixture(name)], PASSPHRASE);
    const db = await databaseOf(archive);
    expect(['routine_step_goals', 'milestone_measure_goals'].map((table) => db.has(table as ReadTable))).toEqual([false, false]);
    db.close();
    const opened = await unlockBackup(archive, { loadSql });
    expect([opened.couldNotOpen, opened.holdsMore, opened.routine, opened.routineDays]).toEqual([[], false, [], []]);
    expect(opened.aims.every((aim) => aim.ongoingAt === null)).toBe(true);
    const { markdown, json } = await saved(opened);
    expect(markdown).not.toContain('## Daily routine');
    expect(json.dailyRoutine).toEqual({ steps: [], days: [] });
    opened.close();
  });

  it('opens one with no routine table at all', async () => {
    const archive = await unsealArchive([fixture(GOLDEN_COUNTS)], PASSPHRASE);
    const opened = await openChanged(archive, GOLDEN_COUNTS, 'DROP TABLE routine_steps');
    expect(opened.routine).toEqual([]);
    expect(opened.counts.map((count) => count.name)).toEqual(['Miles run', 'Mile time']);
    opened.close();
  });
});

describe('a stored day in words', () => {
  it('is the same in every time zone', () => {
    const now = Date.UTC(2026, 11, 19, 12);
    expect(shortDay('2026-12-05', now)).toBe('Dec 5');
    expect(shortDay('2025-12-05', now)).toBe('Dec 5, 2025');
    expect(dayWithYear('2026-12-05')).toBe('Dec 5, 2026');
    expect(longDay('2026-12-06')).toBe('Sunday, December 6, 2026');
    expect(longDay('someday')).toBe('someday');
  });
});
