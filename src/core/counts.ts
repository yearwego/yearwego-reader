import { clockFor } from './clock';
import { aad, open, splitPacked, unpadText, wipe } from './crypto';
import { asBytes, asString, type BackupDatabase, type Row } from './database';
import type { KeyRing } from './keys';

export type CountKind = 'add' | 'check';
export type CountFormat = 'number' | 'time' | 'weight' | 'distance' | 'money' | 'percent';

/** What a number of a count needs to be shown. */
export type CountShape = {
  kind: CountKind;
  format: CountFormat;
  unit: string | null;
  unitLabel: string | null;
};

export type CountEntry = {
  /** The local day, `YYYY-MM-DD`. */
  day: string;
  /** In the base unit (spec §10.6); null when it doesn't open. */
  value: number | null;
  /** Entered at a check-in rather than by hand. */
  fromCheckIn: boolean;
  /** What was written beside the number. */
  note: string | null;
  noteUnreadable: boolean;
};

/** A goal, and in the routine a name, from before it changed. */
export type PastGoal = {
  /** Its first day; null when it was there from the start. */
  from: string | null;
  /** The first day with the next one, so it isn't of that day. */
  until: string;
  /** The name the count had; null when it was the one it has now, or wasn't kept. */
  name: string | null;
  nameUnreadable: boolean;
  /** Null for no goal, and when it doesn't open. */
  goal: number | null;
  goalEach: 'day' | 'week' | 'month' | null;
  goalUnreadable: boolean;
};

/** One count with every number entered for it, whatever uses it (spec §10.6). */
export type Count = CountShape & {
  id: string;
  /** Null when it doesn't open. */
  name: string | null;
  unitUnreadable: boolean;
  /** Every number, oldest first. */
  entries: CountEntry[];
  /** Add it: every number added up. Check it: the newest. Null when there is none to show. */
  total: number | null;
  /** It is a step of the daily routine now. */
  inRoutine: boolean;
  /** The goals and names it had in the routine, the first to stop first (spec §10.7). */
  routineGoals: PastGoal[];
};

/** One count on one milestone, worked out the way the app shows it. */
export type MilestoneCount = CountShape & {
  /** The `Count` it is. */
  countId: string;
  name: string | null;
  goal: number | null;
  goalUnreadable: boolean;
  /** Add it: the goal is for each week or month. Null when it is in all. */
  goalEach: 'week' | 'month' | null;
  /** The goals it had before, the first to stop first. */
  pastGoals: PastGoal[];
  baseline: number | null;
  baselineUnreadable: boolean;
  baselineDay: string | null;
  /** The first and last day whose numbers count toward this milestone; `to` is null while it's open. */
  from: string;
  to: string | null;
  /** The numbers that count toward this milestone, oldest first. */
  entries: CountEntry[];
  /** Add it: the baseline plus every number. Check it: the latest reading, or the baseline. */
  total: number | null;
  /** Check it: the baseline, or the first reading. */
  start: number | null;
  /** Some of its values didn't open. */
  unreadable: boolean;
};

export type CountMilestone = { id: string; createdAt: number; reachedAt: number | null };

/** Every count by id, and the key its sealed values open with. */
export type Counts = { byId: Map<string, Count>; keyOf: (countId: string) => Uint8Array | null };

const FORMATS = new Set<CountFormat>(['number', 'time', 'weight', 'distance', 'money', 'percent']);

function openText(key: Uint8Array | null, packed: Uint8Array | null, aadText: string): string | null {
  if (!key || !packed) return null;
  const split = splitPacked(packed);
  if (!split.ok) return null;
  const padded = open(key, split.parts.nonce, split.parts.ciphertext, aadText);
  if (!padded) return null;
  const text = unpadText(padded);
  wipe(padded);
  return text;
}

/** A sealed number that may be empty, and whether one was there that didn't open. */
export function openOptionalNumber(
  key: Uint8Array | null,
  value: Row[string] | undefined,
  aadText: string,
): { number: number | null; unreadable: boolean } {
  if (value === null || value === undefined) return { number: null, unreadable: false };
  const text = openText(key, asBytes(value), aadText);
  const number = text === null || text.trim() === '' ? Number.NaN : Number(text);
  return Number.isFinite(number) ? { number, unreadable: false } : { number: null, unreadable: true };
}

function kindOf(aggregation: string | null): CountKind {
  return aggregation === 'latest' ? 'check' : 'add';
}

function formatOf(row: Row): CountFormat {
  const format = (asString(row.format) ?? 'number') as CountFormat;
  return FORMATS.has(format) ? format : 'number';
}

function goalEachOf(period: string | null): 'week' | 'month' | null {
  return period === 'week' || period === 'month' ? period : null;
}

export function readable(entries: readonly CountEntry[]): number[] {
  return entries.flatMap((entry) => (entry.value === null ? [] : [entry.value]));
}

export const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** Every number of every count, by count id, oldest first. */
function readEntries(db: BackupDatabase, keyOf: Counts['keyOf']): Map<string, CountEntry[]> {
  const byCount = new Map<string, CountEntry[]>();
  // Notes came on 2026-12-09; `SELECT *` reads a database from before them too.
  for (const row of db.all('SELECT * FROM measure_entries ORDER BY day, created_at, id')) {
    const id = asString(row.id) ?? '';
    const countId = asString(row.measure_id) ?? '';
    const key = keyOf(countId);
    const note = row.encrypted_note ? openText(key, asBytes(row.encrypted_note), aad.measureEntryNote(id)) : null;
    const list = byCount.get(countId) ?? [];
    list.push({
      day: asString(row.day) ?? '',
      value: openOptionalNumber(key, row.encrypted_value, aad.measureEntryValue(id)).number,
      fromCheckIn: asString(row.session_id) !== null,
      note,
      noteUnreadable: Boolean(row.encrypted_note) && note === null,
    });
    byCount.set(countId, list);
  }
  return byCount;
}

/** `rows` by `idColumn`, in their order. */
function groupBy(rows: Row[], idColumn: string): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const id = asString(row[idColumn]) ?? '';
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  return groups;
}

/** Past goals by the first day with the next one, each from where the one before it stopped. */
function pastGoalsFrom(
  rows: Row[],
  openOne: (row: Row) => Omit<PastGoal, 'from' | 'until'>,
): PastGoal[] {
  let from: string | null = null;
  return rows.map((row) => {
    const until = asString(row.until_day) ?? '';
    const past = { from, until, ...openOne(row) };
    from = until;
    return past;
  });
}

function routineGoalsOf(rows: Row[], key: Uint8Array | null, nameNow: string | null): PastGoal[] {
  const past = pastGoalsFrom(rows, (row) => {
    const id = asString(row.id) ?? '';
    const name = row.encrypted_name ? openText(key, asBytes(row.encrypted_name), aad.routineStepGoalName(id)) : null;
    const goal = openOptionalNumber(key, row.encrypted_target, aad.routineStepGoalTarget(id));
    return {
      name,
      nameUnreadable: Boolean(row.encrypted_name) && name === null,
      goal: goal.number,
      goalEach: 'day',
      goalUnreadable: goal.unreadable,
    };
  });
  // A row with no name had the next one kept (spec §10.7).
  return past.map((goal, index) => {
    const name = past.slice(index).find((later) => later.name !== null)?.name ?? null;
    return { ...goal, name: name === nameNow ? null : name };
  });
}

/** Every count there is: on milestones, in the routine, both, or neither. */
export function readCounts(db: BackupDatabase, keys: KeyRing): Counts {
  const rows = db.all('SELECT * FROM measures ORDER BY created_at, id');
  const keyIds = new Map(rows.map((row) => [asString(row.id) ?? '', asString(row.crypto_key_id) ?? '']));
  const keyOf = (countId: string) => keys.dataKey(keyIds.get(countId) ?? '');
  const entries = readEntries(db, keyOf);

  const steps = db.allIfTable(
    'routine_steps',
    'SELECT measure_id, aggregation FROM routine_steps WHERE measure_id IS NOT NULL ORDER BY position, created_at',
  );
  const inRoutine = new Set(steps.map((row) => asString(row.measure_id) ?? ''));
  // The step's own, else the newest milestone's (spec §10.6): the last one read wins.
  const aggregations = new Map(
    [...db.all('SELECT measure_id, aggregation FROM milestone_measures ORDER BY created_at, id'), ...steps].map(
      (row) => [asString(row.measure_id) ?? '', asString(row.aggregation)],
    ),
  );
  const pastRows = groupBy(
    db.allIfTable('routine_step_goals', 'SELECT * FROM routine_step_goals ORDER BY until_day'),
    'measure_id',
  );

  const byId = new Map<string, Count>();
  const add = (id: string, row: Row) => {
    const key = keyOf(id);
    const name = openText(key, asBytes(row.encrypted_name), aad.measureName(id));
    const unitLabel = row.encrypted_unit_label
      ? openText(key, asBytes(row.encrypted_unit_label), aad.measureUnitLabel(id))
      : null;
    const format = formatOf(row);
    const kind = kindOf(aggregations.get(id) ?? (format === 'number' ? 'sum' : 'latest'));
    const own = entries.get(id) ?? [];
    const values = readable(own);
    const latest = kind === 'add' ? sum(values) : values.at(-1)!;
    byId.set(id, {
      id,
      name,
      kind,
      format,
      unit: asString(row.unit),
      unitLabel,
      unitUnreadable: Boolean(row.encrypted_unit_label) && unitLabel === null,
      entries: own,
      total: values.length === 0 ? null : latest,
      inRoutine: inRoutine.has(id),
      routineGoals: routineGoalsOf(pastRows.get(id) ?? [], key, name),
    });
  };
  for (const row of rows) add(asString(row.id) ?? '', row);
  for (const id of entries.keys()) if (!byId.has(id)) add(id, {});
  return { byId, keyOf };
}

/** The routine's counts in its order, then the rest, oldest first. */
export function listCounts({ byId }: Counts, routineOrder: readonly string[]): Count[] {
  const first = routineOrder.flatMap((id) => byId.get(id) ?? []);
  return [...first, ...[...byId.values()].filter((count) => !first.includes(count))];
}

/** Each milestone's counts, by milestone id. */
export function readMilestoneCounts(
  db: BackupDatabase,
  counts: Counts,
  milestones: readonly CountMilestone[],
  now = Date.now(),
  dayOf: (ms: number) => string = clockFor(null).day,
): Map<string, MilestoneCount[]> {
  const result = new Map<string, MilestoneCount[]>();
  const byId = new Map(milestones.map((milestone) => [milestone.id, milestone]));
  const pastRows = groupBy(
    db.allIfTable('milestone_measure_goals', 'SELECT * FROM milestone_measure_goals ORDER BY until_day'),
    'milestone_measure_id',
  );
  // `goal_period` came on 2026-12-09; `SELECT *` reads a database from before it too.
  for (const row of db.all(
    'SELECT * FROM milestone_measures ORDER BY position IS NULL, position, created_at, id',
  )) {
    const milestone = byId.get(asString(row.milestone_id) ?? '');
    const count = counts.byId.get(asString(row.measure_id) ?? '');
    if (!milestone || !count) continue;
    const id = asString(row.id) ?? '';
    const key = counts.keyOf(count.id);
    const goal = openOptionalNumber(key, row.encrypted_target_total, aad.milestoneMeasureTarget(id));
    const start = openOptionalNumber(key, row.encrypted_baseline, aad.milestoneMeasureBaseline(id));
    const baseline = start.number;
    const baselineDay = baseline === null ? null : asString(row.baseline_day);
    const from = baselineDay ?? dayOf(milestone.createdAt);
    const reached = dayOf(milestone.reachedAt ?? now);
    const to = reached < from ? from : reached;
    const entries = count.entries.filter((entry) => entry.day >= from && entry.day <= to);
    const values = readable(entries);
    const kind = kindOf(asString(row.aggregation));
    const pastGoals = pastGoalsFrom(pastRows.get(id) ?? [], (past) => {
      const pastGoal = openOptionalNumber(key, past.encrypted_target, aad.milestoneMeasureGoal(asString(past.id) ?? ''));
      return {
        name: null,
        nameUnreadable: false,
        goal: pastGoal.number,
        goalEach: goalEachOf(asString(past.goal_period)),
        goalUnreadable: pastGoal.unreadable,
      };
    });
    const list = result.get(milestone.id) ?? [];
    list.push({
      countId: count.id,
      name: count.name,
      kind,
      format: count.format,
      unit: count.unit,
      unitLabel: count.unitLabel,
      goal: goal.number,
      goalUnreadable: goal.unreadable,
      goalEach: kind === 'add' ? goalEachOf(asString(row.goal_period)) : null,
      pastGoals,
      baseline,
      baselineUnreadable: start.unreadable,
      baselineDay,
      from,
      to: milestone.reachedAt === null ? null : to,
      entries,
      total: kind === 'add' ? (baseline ?? 0) + sum(values) : (values.at(-1) ?? baseline),
      start: kind === 'add' ? null : (baseline ?? values[0] ?? null),
      unreadable:
        count.name === null ||
        count.unitUnreadable ||
        goal.unreadable ||
        start.unreadable ||
        pastGoals.some((past) => past.goalUnreadable) ||
        entries.some((entry) => entry.value === null || entry.noteUnreadable),
    });
    result.set(milestone.id, list);
  }
  return result;
}
