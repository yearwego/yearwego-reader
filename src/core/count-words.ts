import { dayBefore } from './clock';
import type { Count, CountEntry, CountKind, CountShape, MilestoneCount, PastGoal } from './counts';

const GRAMS_PER: Record<string, number> = { lb: 453.59237, kg: 1000 };
const MILLIMETERS_PER: Record<string, number> = {
  mi: 1_609_344,
  km: 1_000_000,
  m: 1000,
  ft: 304.8,
  in: 25.4,
  cm: 10,
};

function grouped(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value);
}

function duration(ms: number, kind: CountKind): string {
  const sign = ms < 0 ? '−' : '';
  const size = Math.abs(ms);
  if (kind === 'add') {
    const minutes = Math.round(size / 60_000);
    const hours = Math.floor(minutes / 60);
    if (hours === 0) return `${sign}${minutes}m`;
    return minutes % 60 === 0 ? `${sign}${hours}h` : `${sign}${hours}h ${minutes % 60}m`;
  }
  const seconds = Math.round(size / 1000);
  const hours = Math.floor(seconds / 3600);
  const rest = String(seconds % 60).padStart(2, '0');
  if (hours === 0) return `${sign}${Math.floor(seconds / 60)}:${rest}`;
  return `${sign}${hours}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${rest}`;
}

/** “page” for one of “pages”, as the app says it. */
function unitWord(label: string, value: number): string {
  if (Math.abs(value) !== 1) return label;
  if (/(ss|ch|sh|x)es$/i.test(label)) return label.slice(0, -2);
  if (/[^s]s$/i.test(label)) return label.slice(0, -1);
  return label;
}

/** A value as the app shows it, with its unit. */
export function countValue(shape: CountShape, value: number): string {
  switch (shape.format) {
    case 'time':
      return duration(value, shape.kind);
    case 'weight':
      return `${grouped(value / (GRAMS_PER[shape.unit ?? ''] ?? 1))} ${shape.unit ?? 'g'}`;
    case 'distance':
      return `${grouped(value / (MILLIMETERS_PER[shape.unit ?? ''] ?? 1))} ${shape.unit ?? 'mm'}`;
    case 'money':
      try {
        return new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: shape.unit ?? 'USD',
          minimumFractionDigits: Number.isInteger(value / 100) ? 0 : 2,
        }).format(value / 100);
      } catch {
        return `${grouped(value / 100)} ${shape.unit ?? ''}`.trim();
      }
    case 'percent':
      return `${grouped(value * 100)}%`;
    default:
      return shape.unitLabel ? `${grouped(value)} ${unitWord(shape.unitLabel, value)}` : grouped(value);
  }
}

/** “22/20 pages”, “0:45/1:00”. */
export function valueOfGoal(shape: CountShape, value: number, goal: number): string {
  const shown = countValue(shape, value);
  const hasUnit = shape.format === 'weight' || shape.format === 'distance' || shape.format === 'number';
  return `${hasUnit ? shown.split(' ')[0] : shown}/${countValue(shape, goal)}`;
}

/** “+22 pages” for Add it, “10:18” for Check it. */
export function entryValue(shape: CountShape, entry: CountEntry): string {
  if (entry.value === null) return 'Couldn’t be read';
  const sign = shape.kind === 'add' && entry.value >= 0 ? '+' : '';
  return `${sign}${countValue(shape, entry.value)}`;
}

export const A_COUNT = 'A count that couldn’t be read';

/** A step marked in one tap: a goal of 1, with no amount to show. */
export function isOnceEachDay(shape: CountShape, goal: number | null): boolean {
  return shape.format === 'number' && shape.kind === 'add' && goal === 1;
}

/** “20 pages each day”, “once each day”, “no goal”. */
export function dailyGoal(shape: CountShape, { goal, goalUnreadable }: Pick<PastGoal, 'goal' | 'goalUnreadable'>): string {
  if (goalUnreadable) return 'goal couldn’t be read';
  if (goal === null) return 'no goal';
  return isOnceEachDay(shape, goal) ? 'once each day' : `${countValue(shape, goal)} each day`;
}

/** “Before Dec 5”, “Dec 2 to Dec 4”, or “Dec 2” for one day. */
function span(past: PastGoal, dayWords: (day: string) => string): string {
  if (past.from === null) return `Before ${dayWords(past.until)}`;
  const last = dayBefore(past.until);
  return past.from >= last ? dayWords(past.from) : `${dayWords(past.from)} to ${dayWords(last)}`;
}

/** “Before Dec 5: “Read”, 10 pages each day” in the routine, “Before Dec 1: goal 2 each month” on a
 *  milestone. */
export function pastGoalLine(shape: CountShape, past: PastGoal, dayWords: (day: string) => string): string {
  const when = span(past, dayWords);
  if (past.goalEach === 'day') {
    return `${when}: ${past.name === null ? '' : `“${past.name}”, `}${dailyGoal(shape, past)}`;
  }
  if (past.goalUnreadable) return `${when}: goal couldn’t be read`;
  if (past.goal === null) return `${when}: no goal`;
  return `${when}: goal ${countValue(shape, past.goal)}${past.goalEach ? ` each ${past.goalEach}` : ''}`;
}

/** “52 pages in all”, “10:18 latest”, “No numbers yet”. */
export function countTotal(count: Count): string {
  if (count.entries.length === 0) return 'No numbers yet';
  if (count.total === null) return 'Couldn’t be read';
  return `${countValue(count, count.total)} ${count.kind === 'add' ? 'in all' : 'latest'}`;
}

/** A count’s place in the routine, now or before; empty when it was never in it. */
export function routineLines(count: Count, dayWords: (day: string) => string): string[] {
  if (count.inRoutine) return ['In your daily routine'];
  const [last, ...earlier] = [...count.routineGoals].reverse();
  if (!last) return [];
  const goal = dailyGoal(count, last);
  const isAmount = last.goal !== null && !isOnceEachDay(count, last.goal);
  const name = last.name === null ? '' : `“${last.name}”, `;
  return [
    `In your daily routine before ${dayWords(last.until)}, ${name}${isAmount ? `goal ${goal}` : goal}`,
    ...earlier.map((past) => pastGoalLine(count, past, dayWords)),
  ];
}

function milestoneValue(count: MilestoneCount): string[] {
  if (count.kind === 'add') {
    const parts = [`${countValue(count, count.total ?? 0)} so far`];
    if (count.baseline !== null) parts.push(`started at ${countValue(count, count.baseline)}`);
    return parts;
  }
  const parts = [count.total === null ? 'no reading yet' : `${countValue(count, count.total)} latest`];
  if (count.start !== null) parts.push(`started ${countValue(count, count.start)}`);
  return parts;
}

/** One line for a count on a milestone: “Books · 26 so far · goal 24”, “Mile time · 9:48 latest ·
 *  started 11:22 · goal 7:30”, “Dinners · 3 so far · goal 1 each month”. */
export function countLine(count: MilestoneCount): string {
  const parts = [count.name ?? A_COUNT];
  const noneOpened =
    count.unreadable && count.entries.every((entry) => entry.value === null) && count.baseline === null;
  if (!noneOpened) parts.push(...milestoneValue(count));
  if (count.goal !== null) {
    const each = count.goalEach ? ` each ${count.goalEach}` : '';
    parts.push(`goal ${countValue(count, count.goal)}${each}`);
  }
  if (count.unreadable) parts.push('some of it couldn’t be read');
  return parts.join(' · ');
}
