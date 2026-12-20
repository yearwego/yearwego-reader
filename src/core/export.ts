import type { DecryptedAudio } from "./audio";
import { dayWithYear, longDay, zoneSentence, type Clock } from "./clock";
import {
  A_COUNT,
  countLine,
  countTotal,
  dailyGoal,
  entryValue,
  pastGoalLine,
  routineLines,
} from "./count-words";
import type { Count, CountShape, PastGoal } from "./counts";
import {
  everyEntry,
  type Aim,
  type Day,
  type Entry,
  type Journey,
  type Logbook,
  type Outcome,
} from "./logbook";
import type { IntegrityProblem } from "./manifest";
import { blockLine, inlineText, quoteLines } from "./markdown";
import type { Photo } from "./photos";
import { CHECK_IN_QUESTION } from "./prompts";
import { dayStepValue, stepName, type RoutineDay, type RoutineStep } from "./routine";
import { couldNotOpen, type Unopened } from "./unopened";
import { ZipBuilder } from "./zip";

export type ExportSource = Logbook & {
  backupCreatedAt: string | null;
  appVersion: string | null;
  clock: Clock;
  /** It holds something from a newer app that this reader has no name for. */
  holdsMore: boolean;
  problems: IntegrityProblem[];
  decryptAudio: (entry: Entry) => Promise<DecryptedAudio | null>;
};

const OUTCOME_WORDS: Record<Outcome, string> = {
  "did-it": "Did it",
  didnt: "Didn’t",
  waiting: "Not answered yet",
  "no-answer": "No answer",
};

export function outcomeWords(outcome: Outcome): string {
  return OUTCOME_WORDS[outcome];
}

function slugFor(entry: Entry): string {
  if (entry.kind === "aim") return "headed";
  if (entry.kind === "intention") return "intention";
  if (entry.kind === "why") return "why";
  if (entry.kind === "set-aside") return "set-aside";
  if (entry.kind === "extra") return "extra";
  if (entry.kind === "week")
    return entry.recordingType === "reflection" ? "stood-out" : "hardest-to-start";
  if (entry.recordingType === "celebration") return "proud";
  if (entry.recordingType === "fail_reason") return "in-the-way";
  return "reflection";
}

type FilePlan = Map<string, string>;

/** `recordings/<yyyy-mm-dd>-<kind>.<ext>`, numbered when a date repeats. */
function planFileNames(source: ExportSource): FilePlan {
  const plan: FilePlan = new Map();
  const used = new Set<string>();
  for (const { entry, dayMs } of everyEntry(source)) {
    if (!entry.audioPath || plan.has(entry.recordingId)) continue;
    const base = `recordings/${source.clock.day(dayMs)}-${slugFor(entry)}`;
    let name = base;
    for (let count = 2; used.has(name); count += 1) name = `${base}-${count}`;
    used.add(name);
    plan.set(entry.recordingId, name);
  }
  return plan;
}

/** `covers/<yyyy-mm-dd>-<journey|milestone>.jpg`, by the day the photo was chosen, numbered when
 *  one repeats. Each photo once, though a journey's shows on each of its milestones. */
function planPhotos(
  aims: Aim[],
  journeys: Journey[],
  clock: Clock,
): Map<string, { path: string; jpeg: Uint8Array }> {
  const plan = new Map<string, { path: string; jpeg: Uint8Array }>();
  const used = new Set<string>();
  const photos = [...aims, ...journeys]
    .map((owner) => owner.photo)
    .filter((photo): photo is NonNullable<typeof photo> => !!photo?.jpeg)
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const photo of photos) {
    if (plan.has(photo.id)) continue;
    const base = `covers/${clock.day(photo.createdAt)}-${photo.of}`;
    let name = base;
    for (let count = 2; used.has(name); count += 1) name = `${base}-${count}`;
    used.add(name);
    plan.set(photo.id, { path: `${name}.jpg`, jpeg: photo.jpeg! });
  }
  return plan;
}

function photoMarkdown(
  photo: Photo | null,
  written: Map<string, string>,
): string | null {
  if (!photo) return null;
  const file = written.get(photo.id);
  const whose = photo.of === "journey" ? "The journey’s cover photo" : "Cover photo";
  return file ? `${whose}: [${file}](${file})` : `_${whose} couldn’t be opened._`;
}

function entryMarkdown(
  entry: Entry,
  recordingFile: string | null,
  cutShort: boolean,
  fallbackHeading = "Entry",
): string {
  const lines: string[] = [];
  const heading = entry.question ?? fallbackHeading;
  lines.push(`**${heading}**${entry.typed ? " (typed)" : ""}`);
  if (entry.text) {
    lines.push("", quoteLines(entry.text));
  } else if (entry.textProblem === "unreadable") {
    lines.push("", "_The words for this entry couldn’t be read._");
  } else if (entry.textProblem === "no-words") {
    lines.push("", "_No words were heard._");
  } else if (!entry.typed) {
    lines.push("", "_Not transcribed. The recording has the words._");
  }
  if (recordingFile) {
    lines.push("", `Recording: [${recordingFile}](${recordingFile})`);
    if (cutShort)
      lines.push(
        "",
        "_This recording was cut short. Here’s everything that was saved._",
      );
  } else if (!entry.typed) {
    lines.push("", "_The recording couldn’t be opened._");
  }
  return lines.join("\n");
}

/** Recordings and photos go in first, one at a time, then the Markdown and JSON that name them. */
export async function buildExport(source: ExportSource): Promise<Blob> {
  const plan = planFileNames(source);
  const zip = new ZipBuilder();
  const written = new Map<string, string>();
  const cutShort = new Set<string>();

  for (const { entry } of everyEntry(source)) {
    const base = plan.get(entry.recordingId);
    if (!base || written.has(entry.recordingId)) continue;
    const audio = await source.decryptAudio(entry);
    if (!audio || audio.bytes.length === 0) continue;
    const path = `${base}.${audio.extension}`;
    zip.add(path, audio.bytes, false);
    written.set(entry.recordingId, path);
    if (!audio.complete) cutShort.add(entry.recordingId);
  }

  for (const [id, photo] of planPhotos(source.aims, source.journeys, source.clock)) {
    zip.add(photo.path, photo.jpeg, false);
    written.set(id, photo.path);
  }

  const encoder = new TextEncoder();
  zip.add(
    "logbook.md",
    encoder.encode(buildMarkdown(source, written, cutShort)),
    true,
  );
  zip.add(
    "logbook.json",
    encoder.encode(buildJson(source, written, cutShort)),
    true,
  );
  return zip.finish();
}

/** The downloaded file each problem's recording was saved as, by its path in the backup. */
function savedAsByPath(
  source: ExportSource,
  written: Map<string, string>,
): Map<string, string> {
  const saved = new Map<string, string>();
  for (const { entry } of everyEntry(source)) {
    const file = written.get(entry.recordingId);
    if (entry.audioPath && file) saved.set(entry.audioPath, file);
  }
  return saved;
}

function unopenedIn(source: ExportSource, written: Map<string, string>): Unopened[] {
  const unopened = everyEntry(source).filter(
    ({ entry }) => entry.audioPath !== null && !written.has(entry.recordingId),
  );
  return couldNotOpen(source, unopened.length);
}

export const HOLDS_MORE =
  "This backup holds something this reader doesn’t know yet. Look for a newer copy of the reader.";

const pastGoalsMarkdown = (shape: CountShape, past: PastGoal[], indent: string) =>
  [...past]
    .reverse()
    .map((goal) => `${indent}- ${inlineText(pastGoalLine(shape, goal, dayWithYear))}`);

function stepMarkdown(step: RoutineStep, index: number): string[] {
  const start = `${index + 1}. `;
  if (step.kind === "milestone")
    return [`${start}Milestone: ${inlineText(stepName({ step, name: step.milestone.entry.text }))}`];
  if (step.kind === "unknown") return [`${start}${stepName({ step, name: null })}`];
  return [
    `${start}${blockLine(`${step.count.name ?? A_COUNT}: ${dailyGoal(step.count, step)}`)}`,
    ...pastGoalsMarkdown(step.count, step.count.routineGoals, "   "),
  ];
}

function countMarkdown(count: Count): string[] {
  const [inRoutine, ...before] = routineLines(count, dayWithYear);
  const summary = [countTotal(count), inRoutine].filter((line) => line !== undefined);
  return [
    `### ${inlineText(count.name ?? A_COUNT)}`,
    "",
    blockLine(`${summary.join(". ")}.`),
    "",
    ...before.map((line) => `- ${inlineText(line)}`),
    ...(before.length > 0 ? [""] : []),
    ...[...count.entries].reverse().map((entry) => {
      const how = entry.fromCheckIn ? "at your check-in" : "added by hand";
      const note = entry.note ? `. ${entry.note.replace(/\s+/g, " ")}` : "";
      const unopenedNote = entry.noteUnreadable ? ". Its note couldn’t be read" : "";
      const value = entry.value === null ? "couldn’t be read" : entryValue(count, entry);
      return `- ${inlineText(`${entry.day}: ${value}, ${how}${note}${unopenedNote}`)}`;
    }),
    ...(count.entries.length > 0 ? [""] : []),
  ];
}

function routineDayMarkdown(day: RoutineDay): string[] {
  return [
    `**Daily routine** ${day.done} of ${day.steps.length} done`,
    "",
    ...day.steps.map((each) => {
      const value = dayStepValue(each);
      return `- [${each.done ? "x" : " "}] ${inlineText(stepName(each) + (value ? `: ${value}` : ""))}`;
    }),
    "",
  ];
}

export type DateGroup = { day: string; routine: RoutineDay | null; days: Day[] };

/** The routine’s days and the entries’, one group a date, newest first. */
export function byDate({ days, routineDays, clock }: Pick<ExportSource, "days" | "routineDays" | "clock">): DateGroup[] {
  const groups = new Map<string, DateGroup>(
    routineDays.map((routine) => [routine.day, { day: routine.day, routine, days: [] }]),
  );
  for (const day of days) {
    const date = clock.day(day.createdAt);
    const group = groups.get(date) ?? { day: date, routine: null, days: [] };
    group.days.push(day);
    groups.set(date, group);
  }
  return [...groups.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** “Running · I want to run a half marathon”: what a day worked on. */
function milestoneOf(source: ExportSource, milestoneId: string | null): string | null {
  const aim = source.aims.find((each) => each.id === milestoneId);
  if (!aim) return null;
  return [aim.journeyName, aim.entry.text].filter(Boolean).join(" · ") || null;
}

function aimLabel(aim: Aim): string {
  if (aim.current) return "Now";
  if (aim.reachedAt !== null || aim.closedAt !== null) return "Earlier";
  if (aim.setAside) return "Set aside";
  return "Open";
}

export function buildMarkdown(
  source: ExportSource,
  written: Map<string, string>,
  cutShort: ReadonlySet<string> = new Set(),
): string {
  const block = (entry: Entry, fallbackHeading?: string) =>
    entryMarkdown(
      entry,
      written.get(entry.recordingId) ?? null,
      cutShort.has(entry.recordingId),
      fallbackHeading,
    );
  const out: string[] = ["# Your YearWeGo Logbook", ""];
  if (source.backupCreatedAt) {
    const made = Date.parse(source.backupCreatedAt);
    if (!Number.isNaN(made))
      out.push(`From a backup made ${source.clock.longDate(made)}.`, "");
  }
  out.push(zoneSentence(source.clock), "");

  out.push("## Where you’re headed", "");
  if (source.aims.length === 0) out.push("_Nothing saved here._", "");
  source.aims.forEach((aim) => {
    const status: string[] = [`Set ${source.clock.longDate(aim.createdAt)}`];
    if (aim.reachedAt) status.push(`you got there ${source.clock.longDate(aim.reachedAt)}`);
    // Only archives from before 2026-11-20 close a milestone without reaching it (spec §10.3).
    if (aim.closedAt && aim.reachedAt === null)
      status.push(`replaced ${source.clock.longDate(aim.closedAt)}`);
    if (aim.ongoingAt !== null) status.push("ongoing");
    if (aim.aimFor !== null) status.push(`aim for ${source.clock.longDate(aim.aimFor)}`);
    const heading = [aimLabel(aim), aim.journeyName && inlineText(aim.journeyName)]
      .filter(Boolean)
      .join(" · ");
    out.push(`### ${heading}`, "", `${status.join("; ")}.`, "");
    const photoLine = photoMarkdown(aim.photo, written);
    if (photoLine) out.push(photoLine, "");
    out.push(block(aim.entry), "");
    if (aim.counts.length > 0) {
      out.push("Counts:", "");
      for (const count of aim.counts) {
        out.push(`- ${blockLine(countLine(count))}`, ...pastGoalsMarkdown(count, count.pastGoals, "  "));
      }
      out.push("");
    }
  });

  if (source.routine.length > 0) {
    out.push("## Daily routine", "", ...source.routine.flatMap(stepMarkdown), "");
  }

  if (source.counts.length > 0) {
    out.push("## Counts", "", ...source.counts.flatMap(countMarkdown));
  }

  if (source.journeys.length > 0) {
    out.push("## Journeys", "");
    for (const journey of source.journeys) {
      out.push(`### ${inlineText(journey.name ?? "Journey")}`, "");
      if (journey.setAsideAt !== null)
        out.push(`Set aside ${source.clock.longDate(journey.setAsideAt)}.`, "");
      const photoLine = photoMarkdown(journey.photo, written);
      if (photoLine) out.push(photoLine, "");
      for (const entry of [journey.why, journey.setAsideReason]) {
        if (entry) out.push(block(entry), "");
      }
    }
  }

  out.push("## Days", "");
  const groups = byDate(source);
  if (groups.length === 0) out.push("_No days in this backup._", "");
  for (const { day: date, routine, days } of groups) {
    out.push(`### ${longDay(date)}`, "");
    if (routine) out.push(...routineDayMarkdown(routine));
    for (const day of days) {
      const milestone = milestoneOf(source, day.milestoneId);
      if (milestone) out.push(blockLine(milestone), "");
      if (day.intention) out.push(block(day.intention), "");
      out.push(`**${CHECK_IN_QUESTION}** ${outcomeWords(day.outcome)}`, "");
      if (day.answer) out.push(block(day.answer), "");
    }
  }

  if (source.weeks.length > 0) {
    out.push("## Your weeks", "");
    for (const week of source.weeks) {
      out.push(`### ${source.clock.longDate(week.createdAt)}`, "");
      for (const entry of [week.stoodOut, week.hardest]) {
        if (entry) out.push(block(entry), "");
      }
    }
  }

  if (source.extras.length > 0) {
    out.push("## Other recordings", "");
    for (const entry of source.extras) {
      out.push(
        `### ${source.clock.longDate(entry.createdAt)}`,
        "",
        block(entry, "Extra take"),
        "",
      );
    }
  }

  const unopened = unopenedIn(source, written);
  if (unopened.length > 0 || source.holdsMore) {
    out.push("## What couldn’t be opened", "");
    out.push(...unopened.map((each) => `- ${inlineText(each.shown)}`));
    if (unopened.length > 0) out.push("");
    if (source.holdsMore) out.push(HOLDS_MORE, "");
  }

  if (source.problems.length > 0) {
    out.push("## Problems found in the backup", "");
    const savedAs = savedAsByPath(source, written);
    for (const problem of source.problems) {
      const file = problem.path ? savedAs.get(problem.path) : undefined;
      const saved = file ? `, saved as ${file}` : "";
      out.push(`- ${inlineText(problem.kind)}: ${inlineText(problem.path ?? "")}${saved}`);
    }
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

function entryJson(
  entry: Entry | null,
  written: Map<string, string>,
  cutShort: ReadonlySet<string>,
) {
  if (!entry) return null;
  return {
    question: entry.question,
    text: entry.text,
    typed: entry.typed,
    recordedAt: new Date(entry.createdAt).toISOString(),
    recording: written.get(entry.recordingId) ?? null,
    durationMs: entry.durationMs,
    cutShort: cutShort.has(entry.recordingId),
    textProblem: entry.textProblem,
  };
}

function pastGoalJson(shape: CountShape, past: PastGoal) {
  return {
    from: past.from,
    until: past.until,
    name: past.name,
    goal: past.goal,
    goalEach: past.goalEach,
    shown: pastGoalLine(shape, past, dayWithYear),
    unreadable: past.goalUnreadable || past.nameUnreadable,
  };
}

function stepJson(step: RoutineStep) {
  if (step.kind === "count") {
    return {
      kind: "count",
      count: step.count.id,
      name: step.count.name,
      goalEachDay: step.goal,
      shown: dailyGoal(step.count, step),
      pastGoals: step.count.routineGoals.map((past) => pastGoalJson(step.count, past)),
      unreadable: step.goalUnreadable || step.count.name === null,
    };
  }
  if (step.kind === "milestone") {
    return { kind: "milestone", milestone: step.milestone.id, name: step.milestone.entry.text, unreadable: false };
  }
  return { kind: "unknown", name: null, unreadable: true };
}

function countJson(count: Count) {
  return {
    id: count.id,
    name: count.name,
    kind: count.kind === "add" ? "add-it" : "check-it",
    format: count.format,
    unit: count.unit,
    unitWord: count.unitLabel,
    total: count.total,
    shown: countTotal(count),
    inDailyRoutine: count.inRoutine,
    pastGoals: count.routineGoals.map((past) => pastGoalJson(count, past)),
    unreadable: count.name === null || count.unitUnreadable,
    entries: count.entries.map((entry) => ({
      day: entry.day,
      value: entry.value,
      shown: entryValue(count, entry),
      atCheckIn: entry.fromCheckIn,
      note: entry.note,
      unreadable: entry.value === null || entry.noteUnreadable,
    })),
  };
}

export function buildJson(
  source: ExportSource,
  written: Map<string, string>,
  cutShort: ReadonlySet<string> = new Set(),
): string {
  const entryOf = (one: Entry | null) => entryJson(one, written, cutShort);
  const savedAs = savedAsByPath(source, written);
  const iso = (ms: number | null) =>
    ms === null ? null : new Date(ms).toISOString();
  return `${JSON.stringify(
    {
      format: "yearwego-logbook",
      version: 2,
      backup: {
        createdAt: source.backupCreatedAt,
        appVersion: source.appVersion,
        timeZone: source.clock.zone,
      },
      whereYoureHeaded: source.aims.map((aim) => ({
        id: aim.id,
        current: aim.current,
        setAside: aim.setAside,
        journey: aim.journeyName,
        photo: aim.photo
          ? { of: aim.photo.of, file: written.get(aim.photo.id) ?? null }
          : null,
        counts: aim.counts.map((count) => ({
          id: count.countId,
          name: count.name,
          kind: count.kind === "add" ? "add-it" : "check-it",
          format: count.format,
          unit: count.unit,
          unitWord: count.unitLabel,
          goal: count.goal,
          goalEach: count.goalEach,
          start: count.kind === "add" ? count.baseline : count.start,
          startDay: count.baselineDay,
          total: count.total,
          shown: countLine(count),
          from: count.from,
          to: count.to,
          pastGoals: count.pastGoals.map((past) => pastGoalJson(count, past)),
          unreadable: count.unreadable,
        })),
        setAt: iso(aim.createdAt),
        ongoingAt: iso(aim.ongoingAt),
        aimFor: aim.aimFor === null ? null : source.clock.day(aim.aimFor),
        reachedAt: iso(aim.reachedAt),
        closedAt: iso(aim.closedAt),
        replacedAt: aim.reachedAt === null ? iso(aim.closedAt) : null,
        entry: entryOf(aim.entry),
      })),
      dailyRoutine: {
        steps: source.routine.map(stepJson),
        days: source.routineDays.map((day) => ({
          date: day.day,
          done: day.done,
          steps: day.steps.map((each) => ({
            name: each.name,
            value: each.value,
            goal: each.goal,
            done: each.done,
            shown: dayStepValue(each),
            unreadable: each.unreadable || each.goalUnreadable,
          })),
        })),
      },
      counts: source.counts.map(countJson),
      journeys: source.journeys.map((journey) => ({
        name: journey.name,
        setAsideAt: iso(journey.setAsideAt),
        photo: journey.photo
          ? { file: written.get(journey.photo.id) ?? null }
          : null,
        why: entryOf(journey.why),
        setAsideReason: entryOf(journey.setAsideReason),
      })),
      days: source.days.map((day) => ({
        date: source.clock.day(day.createdAt),
        startedAt: iso(day.createdAt),
        checkInDueAt: iso(day.checkAt),
        kind: "day",
        checkInQuestion: CHECK_IN_QUESTION,
        milestone: day.milestoneId,
        outcome: day.outcome,
        intention: entryOf(day.intention),
        answer: entryOf(day.answer),
      })),
      weeks: source.weeks.map((week) => ({
        date: source.clock.day(week.createdAt),
        startedAt: iso(week.createdAt),
        milestone: week.milestoneId,
        stoodOut: entryOf(week.stoodOut),
        hardestToStart: entryOf(week.hardest),
      })),
      otherRecordings: source.extras.map((extra) => ({
        ...entryOf(extra),
        recordingType: extra.recordingType,
      })),
      couldNotOpen: unopenedIn(source, written),
      holdsMore: source.holdsMore,
      problems: source.problems.map((problem) => ({
        ...problem,
        savedAs: problem.path ? (savedAs.get(problem.path) ?? null) : null,
      })),
    },
    null,
    2,
  )}\n`;
}
