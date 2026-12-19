import type { Count, PastGoal } from './counts';
import { everyEntry, type Logbook } from './logbook';

export type UnopenedKind =
  | 'words'
  | 'recording'
  | 'photo'
  | 'journey-name'
  | 'step'
  | 'count-name'
  | 'unit'
  | 'number'
  | 'note'
  | 'goal'
  | 'past-name'
  | 'starting-number';

/** Something in the backup that didn't open, and how many of it. */
export type Unopened = {
  what: UnopenedKind;
  /** The count it is in; null when it isn't in one, or the count's name didn't open either. */
  where: string | null;
  howMany: number;
  shown: string;
};

const some = (howMany: number, one: string, many: string) => `${howMany} ${howMany === 1 ? one : many}`;

const OUTSIDE_COUNTS: [UnopenedKind, (howMany: number) => string][] = [
  ['words', (howMany) => `The words of ${some(howMany, 'entry', 'entries')}`],
  ['recording', (howMany) => some(howMany, 'recording', 'recordings')],
  ['photo', (howMany) => some(howMany, 'cover photo', 'cover photos')],
  ['journey-name', (howMany) => (howMany === 1 ? 'A journey’s name' : `The names of ${howMany} journeys`)],
  ['step', (howMany) => (howMany === 1 ? 'A step of your daily routine' : `${howMany} steps of your daily routine`)],
  ['count-name', (howMany) => (howMany === 1 ? 'A count’s name' : `The names of ${howMany} counts`)],
];

const INSIDE_A_COUNT: [UnopenedKind, string, string][] = [
  ['number', 'number', 'numbers'],
  ['note', 'note', 'notes'],
  ['unit', 'unit', 'units'],
  ['goal', 'goal', 'goals'],
  ['past-name', 'earlier name', 'earlier names'],
  ['starting-number', 'starting number', 'starting numbers'],
];

const howManyOf = <T>(items: readonly T[], test: (item: T) => boolean) => items.filter(test).length;

function insideCount(count: Count, book: Logbook): Partial<Record<UnopenedKind, number>> {
  const onMilestones = book.aims.flatMap((aim) => aim.counts).filter((each) => each.countId === count.id);
  const steps = book.routine.filter((step) => step.kind === 'count' && step.count.id === count.id);
  const goals: Pick<PastGoal, 'goalUnreadable'>[] = [
    ...count.routineGoals,
    ...onMilestones,
    ...onMilestones.flatMap((each) => each.pastGoals),
    ...steps.filter((step) => step.kind === 'count'),
  ];
  return {
    number: howManyOf(count.entries, (entry) => entry.value === null),
    note: howManyOf(count.entries, (entry) => entry.noteUnreadable),
    unit: count.unitUnreadable ? 1 : 0,
    goal: howManyOf(goals, (goal) => goal.goalUnreadable),
    'past-name': howManyOf(count.routineGoals, (goal) => goal.nameUnreadable),
    'starting-number': howManyOf(onMilestones, (each) => each.baselineUnreadable),
  };
}

/** Everything in the backup that didn't open, for the page and the download to name.
 *  `unopenedRecordings` is for the download, which opens every one. */
export function couldNotOpen(book: Logbook, unopenedRecordings?: number): Unopened[] {
  const entries = everyEntry(book).map(({ entry }) => entry);
  const photos = new Map([...book.aims, ...book.journeys].map(({ photo }) => [photo?.id, photo]));
  const outside: Partial<Record<UnopenedKind, number>> = {
    words: howManyOf(entries, (entry) => entry.textProblem === 'unreadable'),
    recording:
      unopenedRecordings ?? howManyOf(entries, (entry) => entry.audioPath !== null && !entry.audioInBackup),
    photo: howManyOf([...photos.values()], (photo) => photo !== null && photo.jpeg === null),
    'journey-name': howManyOf(book.journeys, (journey) => journey.name === null),
    step: howManyOf(book.routine, (step) => step.kind === 'unknown'),
    'count-name': howManyOf(book.counts, (count) => count.name === null),
  };
  const list: Unopened[] = [];
  for (const [what, words] of OUTSIDE_COUNTS) {
    const howMany = outside[what] ?? 0;
    if (howMany > 0) list.push({ what, where: null, howMany, shown: words(howMany) });
  }
  for (const count of book.counts) {
    const inside = insideCount(count, book);
    for (const [what, one, many] of INSIDE_A_COUNT) {
      const howMany = inside[what] ?? 0;
      if (howMany === 0) continue;
      list.push({ what, where: count.name, howMany, shown: `${some(howMany, one, many)} in ${count.name ?? 'a count'}` });
    }
  }
  return list;
}
