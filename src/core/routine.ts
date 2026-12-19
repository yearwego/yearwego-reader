import { countValue, isOnceEachDay, valueOfGoal } from './count-words';
import { aad } from './crypto';
import { openOptionalNumber, readable, sum, type Count, type CountEntry, type Counts } from './counts';
import { asNumber, asString, type BackupDatabase } from './database';
import type { Aim } from './logbook';

/** A goal each day; null for none, and when it doesn't open. */
type Goal = { goal: number | null; goalUnreadable: boolean };

export type RoutineCountStep = Goal & { kind: 'count'; id: string; count: Count };
export type RoutineMilestoneStep = { kind: 'milestone'; id: string; milestone: Aim };

/** One step of the daily routine (spec §10.7). `unknown` is one whose count or milestone isn't in
 *  the backup. */
export type RoutineStep = RoutineCountStep | RoutineMilestoneStep | { kind: 'unknown'; id: string };

/** A step as it was on one day: the goal and name it had, and the number that day. */
export type RoutineDayStep = Goal & {
  step: RoutineStep;
  name: string | null;
  /** The day's total (Add it), or its best or newest reading (Check it); null for none. */
  value: number | null;
  /** Some of the day's numbers didn't open. */
  unreadable: boolean;
  done: boolean;
};

export type RoutineDay = { day: string; done: number; steps: RoutineDayStep[] };

/** The routine's steps as it is now, in order. */
export function readRoutineSteps(db: BackupDatabase, counts: Counts, aims: readonly Aim[]): RoutineStep[] {
  return db
    .allIfTable('routine_steps', 'SELECT * FROM routine_steps ORDER BY position, created_at')
    .map((row): RoutineStep => {
      const id = asString(row.id) ?? '';
      const milestone = aims.find((aim) => aim.id === asString(row.milestone_id));
      if (milestone) return { kind: 'milestone', id, milestone };
      const count = counts.byId.get(asString(row.measure_id) ?? '');
      if (!count) return { kind: 'unknown', id };
      const goal = openOptionalNumber(counts.keyOf(count.id), row.encrypted_target, aad.routineStepTarget(id));
      return { kind: 'count', id, count, goal: goal.number, goalUnreadable: goal.unreadable };
    });
}

/** The local days each milestone was checked in as done, as `<day>|<milestone id>`. */
function doneMilestones(db: BackupDatabase, dayOf: (ms: number) => string): Set<string> {
  const rows = db.all(
    `SELECT done_at, milestone_id FROM sessions
     WHERE flow = 'core' AND status_id != 'pending' AND did_goal = 1
       AND done_at IS NOT NULL AND milestone_id IS NOT NULL`,
  );
  return new Set(rows.map((row) => `${dayOf(asNumber(row.done_at) ?? 0)}|${asString(row.milestone_id)}`));
}

function valueOn(count: Count, onDay: readonly CountEntry[], goal: Goal): number | null {
  const values = readable(onDay);
  if (values.length === 0) return null;
  if (count.kind === 'add') return sum(values);
  return goal.goal === null ? values.at(-1)! : Math.max(...values);
}

function isDone(value: number | null, { goal, goalUnreadable }: Goal): boolean {
  if (value === null || goalUnreadable) return false;
  return goal === null || value >= goal;
}

function countStepOn(step: RoutineCountStep, day: string): RoutineDayStep {
  const { count } = step;
  const past = count.routineGoals.find((goal) => goal.until > day);
  const goal: Goal = past ?? step;
  const onDay = count.entries.filter((entry) => entry.day === day);
  const value = valueOn(count, onDay, goal);
  return {
    step,
    name: past?.name ?? count.name,
    goal: goal.goal,
    goalUnreadable: goal.goalUnreadable,
    value,
    unreadable: onDay.some((entry) => entry.value === null),
    done: isDone(value, goal),
  };
}

/** Each day with a number for a count in the routine, newest first, with the steps the routine has
 *  now and the goals and names they had then (spec §10.7). */
export function readRoutineDays(
  db: BackupDatabase,
  steps: readonly RoutineStep[],
  dayOf: (ms: number) => string,
): RoutineDay[] {
  const counted = new Set(
    steps.flatMap((step) => (step.kind === 'count' ? step.count.entries.map((entry) => entry.day) : [])),
  );
  const done = doneMilestones(db, dayOf);
  return [...counted]
    .sort((a, b) => b.localeCompare(a))
    .map((day) => {
      const onDay = steps.map((step): RoutineDayStep => {
        if (step.kind === 'count') return countStepOn(step, day);
        return {
          step,
          name: step.kind === 'milestone' ? step.milestone.entry.text : null,
          goal: null,
          goalUnreadable: false,
          value: null,
          unreadable: false,
          done: step.kind === 'milestone' && done.has(`${day}|${step.milestone.id}`),
        };
      });
      return { day, done: onDay.filter((each) => each.done).length, steps: onDay };
    });
}

/** “22/20 pages”, “35m”, “couldn’t be read”; null when there is nothing to add to the mark. */
export function dayStepValue({ step, value, goal, goalUnreadable, unreadable }: RoutineDayStep): string | null {
  if (step.kind !== 'count') return null;
  if (value === null) return unreadable ? 'couldn’t be read' : null;
  const parts: string[] = [];
  if (goal === null) parts.push(countValue(step.count, value));
  else if (!isOnceEachDay(step.count, goal)) parts.push(valueOfGoal(step.count, value, goal));
  if (goalUnreadable) parts.push('goal couldn’t be read');
  if (unreadable) parts.push('some couldn’t be read');
  return parts.join(', ') || null;
}

export const A_STEP = 'A step that couldn’t be read';

/** What to call a step whose words aren't there to show. */
export function stepName({ step, name }: Pick<RoutineDayStep, 'step' | 'name'>): string {
  if (name !== null) return name;
  return step.kind === 'milestone' ? 'A milestone' : A_STEP;
}
