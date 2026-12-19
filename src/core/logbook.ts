import { listCounts, readCounts, readMilestoneCounts, type Count, type Counts, type MilestoneCount } from './counts';
import { readPhotos, type Photo, type Photos } from './photos';
import { aad, open, splitPacked, unpadText } from './crypto';
import { asBytes, asNumber, asString, type BackupDatabase, type Row } from './database';
import type { KeyRing } from './keys';
import { questionFor } from './prompts';
import { readRoutineDays, readRoutineSteps, type RoutineDay, type RoutineStep } from './routine';
import type { ZipEntries } from './zip';

export type EntryKind = 'intention' | 'answer' | 'aim' | 'why' | 'set-aside' | 'week' | 'extra';

export type Entry = {
  recordingId: string;
  kind: EntryKind;
  recordingType: string;
  /** The app’s key for the question it answered; null before keys were stored. */
  promptKey: string | null;
  question: string | null;
  createdAt: number;
  typed: boolean;
  text: string | null;
  /** Why there are no words: never transcribed, no words were heard, or the words did not decrypt. */
  textProblem: 'not-transcribed' | 'no-words' | 'unreadable' | null;
  /** Inner-zip path of the encrypted audio, for a spoken entry. */
  audioPath: string | null;
  audioInBackup: boolean;
  durationMs: number | null;
  cryptoKeyId: string;
};

export type Outcome = 'did-it' | 'didnt' | 'waiting' | 'no-answer';

export type Day = {
  sessionId: string;
  createdAt: number;
  checkAt: number | null;
  outcome: Outcome;
  /** The milestone it worked on; null before journeys. */
  milestoneId: string | null;
  intention: Entry | null;
  answer: Entry | null;
};

export type Aim = {
  id: string;
  createdAt: number;
  reachedAt: number | null;
  closedAt: number | null;
  /** The one the app is working on: the open milestone focused last (spec §10.3). */
  current: boolean;
  /** Its journey is set aside. */
  setAside: boolean;
  /** When it became Ongoing: something kept up, with no day to reach it by. */
  ongoingAt: number | null;
  /** The day to reach it by. */
  aimFor: number | null;
  /** The journey it belongs to: `Journey` when its name doesn’t open, null when it is in none. */
  journeyName: string | null;
  /** Its counts (spec §10.6); empty when it has none. */
  counts: MilestoneCount[];
  /** Its own photo, else its journey's (spec §8.3); null for a scene. */
  photo: Photo | null;
  entry: Entry;
};

export type Journey = {
  id: string;
  createdAt: number;
  /** Null when it doesn't open. */
  name: string | null;
  setAsideAt: number | null;
  why: Entry | null;
  setAsideReason: Entry | null;
  photo: Photo | null;
};

export type Week = {
  sessionId: string;
  createdAt: number;
  /** The milestone picked for the week after. */
  milestoneId: string | null;
  stoodOut: Entry | null;
  hardest: Entry | null;
};

export type Logbook = {
  aims: Aim[];
  /** The daily routine's steps, in order. */
  routine: RoutineStep[];
  /** Each day with a number for the routine, newest first. */
  routineDays: RoutineDay[];
  /** Every count with every number, the routine's first. */
  counts: Count[];
  days: Day[];
  journeys: Journey[];
  weeks: Week[];
  extras: Entry[];
};

/** The parts of a Logbook that hold entries. */
export type Entries = Pick<Logbook, 'aims' | 'days' | 'journeys' | 'weeks' | 'extras'>;

/** Every entry, in the order the download names its files. */
export function everyEntry(book: Entries): { entry: Entry; dayMs: number }[] {
  const out: { entry: Entry; dayMs: number }[] = [];
  const add = (entry: Entry | null, dayMs: number) => {
    if (entry) out.push({ entry, dayMs });
  };
  for (const aim of [...book.aims].reverse()) add(aim.entry, aim.createdAt);
  for (const day of [...book.days].reverse()) {
    add(day.intention, day.createdAt);
    add(day.answer, day.createdAt);
  }
  for (const journey of book.journeys) {
    if (journey.why) add(journey.why, journey.why.createdAt);
    if (journey.setAsideReason) add(journey.setAsideReason, journey.setAsideReason.createdAt);
  }
  for (const week of [...book.weeks].reverse()) {
    add(week.stoodOut, week.createdAt);
    add(week.hardest, week.createdAt);
  }
  for (const entry of [...book.extras].reverse()) add(entry, entry.createdAt);
  return out;
}

/** The recording and its transcript, for the `sessions s`, `recordings r`, and `transcripts t` of a query. */
const ENTRY_COLUMNS = `s.flow AS flow, r.id AS recording_id, r.recording_type_id AS recording_type,
  r.created_at AS recording_created_at, r.src AS src, r.duration_ms AS duration_ms,
  r.crypto_key_id AS crypto_key_id, r.prompt_key AS prompt_key,
  t.id AS transcript_id, t.encrypted_text AS encrypted_text, t.transcript_quality AS transcript_quality`;

function recordingFileName(src: string): string | null {
  const path = src.split('?')[0]?.split('#')[0] ?? src;
  const last = path.split('/').pop();
  if (!last) return null;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export class LogbookBuilder {
  private readonly db: BackupDatabase;
  private readonly keys: KeyRing;
  private readonly entries: ZipEntries;
  private readonly dayOf: (ms: number) => string;
  private readonly allCounts: Counts;
  readonly photos: Photos;

  constructor(
    db: BackupDatabase,
    keys: KeyRing,
    innerEntries: ZipEntries,
    photoFiles: ReadonlyMap<string, Uint8Array>,
    dayOf: (ms: number) => string,
  ) {
    this.db = db;
    this.dayOf = dayOf;
    this.keys = keys;
    this.entries = innerEntries;
    this.photos = readPhotos(db, keys, photoFiles);
    this.allCounts = readCounts(db, keys);
  }

  private entryFrom(row: Row, kind: EntryKind): Entry {
    const recordingId = asString(row.recording_id) ?? '';
    const cryptoKeyId = asString(row.crypto_key_id) ?? '';
    const src = asString(row.src);
    const fileName = src ? recordingFileName(src) : null;
    const audioPath = fileName ? `recordings/${fileName}` : null;
    const recordingType = asString(row.recording_type) ?? '';
    const flow = asString(row.flow) ?? 'core';

    let text: string | null = null;
    let textProblem: Entry['textProblem'] = 'not-transcribed';
    const transcriptId = asString(row.transcript_id);
    const encryptedText = asBytes(row.encrypted_text);
    if (transcriptId && encryptedText) {
      const split = splitPacked(encryptedText);
      const key = this.keys.dataKey(cryptoKeyId);
      const plaintext =
        key && split.ok
          ? open(key, split.parts.nonce, split.parts.ciphertext, aad.transcript(transcriptId))
          : null;
      if (plaintext) {
        text = new TextDecoder().decode(plaintext);
        textProblem = null;
      } else {
        textProblem = 'unreadable';
      }
    }
    if (transcriptId && asString(row.transcript_quality) === 'empty') {
      text = null;
      textProblem = 'no-words';
    }

    return {
      recordingId,
      kind,
      recordingType,
      promptKey: asString(row.prompt_key),
      question: questionFor(asString(row.prompt_key), flow, recordingType),
      createdAt: asNumber(row.recording_created_at) ?? 0,
      typed: src === null,
      text,
      textProblem,
      audioPath,
      audioInBackup: audioPath !== null && this.entries.has(audioPath),
      durationMs: asNumber(row.duration_ms),
      cryptoKeyId,
    };
  }

  days(): Day[] {
    const rows = this.db.all(
      `SELECT s.id AS session_id, s.created_at AS session_created_at, s.status_id AS session_status,
              s.check_at AS check_at, s.did_goal AS did_goal, s.milestone_id AS milestone_id, ${ENTRY_COLUMNS}
       FROM sessions s
       JOIN recordings r ON r.session_id = s.id AND r.status_id = 'done'
         AND r.recording_type_id IN ('goal', 'celebration', 'fail_reason')
       LEFT JOIN transcripts t ON t.recording_id = r.id
       WHERE s.flow = 'core' AND s.status_id != 'pending'
       ORDER BY s.created_at DESC, s.id DESC, r.created_at DESC`,
    );

    const days: Day[] = [];
    let current: Day | null = null;
    for (const row of rows) {
      const sessionId = asString(row.session_id) ?? '';
      if (!current || current.sessionId !== sessionId) {
        current = {
          sessionId,
          createdAt: asNumber(row.session_created_at) ?? 0,
          checkAt: asNumber(row.check_at),
          outcome: outcomeFor(asNumber(row.did_goal), asString(row.session_status)),
          milestoneId: asString(row.milestone_id),
          intention: null,
          answer: null,
        };
        days.push(current);
      }
      if (asString(row.recording_type) === 'goal') {
        current.intention ??= this.entryFrom(row, 'intention');
      } else {
        current.answer ??= this.entryFrom(row, 'answer');
      }
    }
    return days;
  }

  private entryById(recordingId: string | null, kind: EntryKind): Entry | null {
    if (!recordingId) return null;
    const [row] = this.db.all(
      `SELECT ${ENTRY_COLUMNS}
       FROM recordings r
       JOIN sessions s ON s.id = r.session_id
       LEFT JOIN transcripts t ON t.recording_id = r.id
       WHERE r.id = ? AND r.status_id = 'done'`,
      [recordingId],
    );
    return row ? this.entryFrom(row, kind) : null;
  }

  /** As the app lists them: those not set aside by position, then those set aside, newest first. */
  journeys(): Journey[] {
    const rows = this.db.all(
      `SELECT j.id AS journey_id, j.created_at AS journey_created_at, j.crypto_key_id AS journey_key_id,
              j.encrypted_name AS encrypted_journey_name, j.set_aside_at AS set_aside_at,
              j.position AS position, j.why_recording_id AS why_recording_id,
              j.set_aside_recording_id AS set_aside_recording_id
       FROM journeys j`,
    );
    const listed = rows.map((row) => ({
      position: asNumber(row.position),
      journey: {
        id: asString(row.journey_id) ?? '',
        createdAt: asNumber(row.journey_created_at) ?? 0,
        name: this.journeyNameFrom(row),
        setAsideAt: asNumber(row.set_aside_at),
        why: this.entryById(asString(row.why_recording_id), 'why'),
        setAsideReason: this.entryById(asString(row.set_aside_recording_id), 'set-aside'),
        photo: this.photos.journeys.get(asString(row.journey_id) ?? '') ?? null,
      },
    }));
    listed.sort((a, b) => journeyOrder(a.journey, a.position, b.journey, b.position));
    return listed.map(({ journey }) => journey);
  }

  /** Your week: what stood out, and what feels hardest to start; the newest take of each. */
  weeks(): Week[] {
    const rows = this.db.all(
      `SELECT s.id AS session_id, s.created_at AS session_created_at, s.milestone_id AS milestone_id, ${ENTRY_COLUMNS}
       FROM sessions s
       JOIN recordings r ON r.session_id = s.id AND r.status_id = 'done'
         AND r.recording_type_id IN ('reflection', 'hardest_part')
       LEFT JOIN transcripts t ON t.recording_id = r.id
       WHERE s.flow = 'week' AND s.status_id != 'pending'
       ORDER BY s.created_at DESC, s.id DESC, r.created_at DESC`,
    );
    const weeks: Week[] = [];
    let current: Week | null = null;
    for (const row of rows) {
      const sessionId = asString(row.session_id) ?? '';
      if (!current || current.sessionId !== sessionId) {
        current = {
          sessionId,
          createdAt: asNumber(row.session_created_at) ?? 0,
          milestoneId: asString(row.milestone_id),
          stoodOut: null,
          hardest: null,
        };
        weeks.push(current);
      }
      if (asString(row.recording_type) === 'reflection') {
        current.stoodOut ??= this.entryFrom(row, 'week');
      } else {
        current.hardest ??= this.entryFrom(row, 'week');
      }
    }
    return weeks;
  }

  routine(aims: readonly Aim[]): RoutineStep[] {
    return readRoutineSteps(this.db, this.allCounts, aims);
  }

  routineDays(steps: readonly RoutineStep[]): RoutineDay[] {
    return readRoutineDays(this.db, steps, this.dayOf);
  }

  counts(steps: readonly RoutineStep[]): Count[] {
    return listCounts(this.allCounts, steps.flatMap((step) => (step.kind === 'count' ? [step.count.id] : [])));
  }

  /** Every other finished recording, newest first. */
  extras(listed: ReadonlySet<string>): Entry[] {
    const rows = this.db.all(
      `SELECT ${ENTRY_COLUMNS}
       FROM recordings r
       JOIN sessions s ON s.id = r.session_id
       LEFT JOIN transcripts t ON t.recording_id = r.id
       WHERE r.status_id = 'done'
       ORDER BY r.created_at DESC, r.id DESC`,
    );
    return rows
      .filter((row) => !listed.has(asString(row.recording_id) ?? ''))
      .map((row) => this.entryFrom(row, 'extra'))
      .filter((entry) => !entry.typed || entry.text !== null || entry.textProblem === 'unreadable');
  }

  /** Text in the sealed column was never sealed and reads as it is (spec §8.2). Null when it won't open. */
  private journeyNameFrom(row: Row): string | null {
    const value = row.encrypted_journey_name;
    if (typeof value === 'string') return value;
    const blob = asBytes(value);
    const journeyId = asString(row.journey_id);
    const keyId = asString(row.journey_key_id);
    if (!blob || !journeyId || !keyId) return null;
    const split = splitPacked(blob);
    const key = this.keys.dataKey(keyId);
    if (!split.ok || !key) return null;
    const padded = open(key, split.parts.nonce, split.parts.ciphertext, aad.journeyName(journeyId));
    return padded ? unpadText(padded) : null;
  }

  aims(): Aim[] {
    const rows = this.db.all(
      // `m.*`: `ongoing_at` came on 2026-12-09, and a database from before it has no such column.
      `SELECT m.*, m.id AS milestone_id, m.created_at AS milestone_created_at,
              j.id AS journey_id, j.crypto_key_id AS journey_key_id,
              j.encrypted_name AS encrypted_journey_name, j.set_aside_at AS set_aside_at,
              ${ENTRY_COLUMNS}
       FROM milestones m
       JOIN recordings r ON r.id = m.recording_id
       JOIN sessions s ON s.id = r.session_id
       LEFT JOIN journey_milestones jm ON jm.milestone_id = m.id
       LEFT JOIN journeys j ON j.id = jm.journey_id
       LEFT JOIN transcripts t ON t.recording_id = r.id
       ORDER BY m.created_at DESC, m.id DESC`,
    );
    const counts = readMilestoneCounts(
      this.db,
      this.allCounts,
      rows.map((row) => ({
        id: asString(row.milestone_id) ?? '',
        createdAt: asNumber(row.milestone_created_at) ?? 0,
        reachedAt: asNumber(row.reached_at),
      })),
      Date.now(),
      this.dayOf,
    );
    const aims = rows.map((row) => ({
      id: asString(row.milestone_id) ?? '',
      createdAt: asNumber(row.milestone_created_at) ?? 0,
      reachedAt: asNumber(row.reached_at),
      closedAt: asNumber(row.closed_at),
      ongoingAt: asNumber(row.ongoing_at),
      aimFor: asNumber(row.target_date),
      journeyName: asString(row.journey_id) ? (this.journeyNameFrom(row) ?? 'Journey') : null,
      counts: counts.get(asString(row.milestone_id) ?? '') ?? [],
      photo:
        this.photos.milestones.get(asString(row.milestone_id) ?? '') ??
        this.photos.journeys.get(asString(row.journey_id) ?? '') ??
        null,
      focusedAt: asNumber(row.focused_at),
      setAside: asNumber(row.set_aside_at) !== null,
      entry: this.entryFrom(row, 'aim'),
    }));
    // Many are open at once; the current one is the unreached milestone focused last (spec §10.3).
    const open = aims.filter((aim) => aim.reachedAt === null && !aim.setAside);
    const current = [...open].sort(
      (a, b) => (b.focusedAt ?? b.createdAt) - (a.focusedAt ?? a.createdAt),
    )[0];
    const ordered = current ? [current, ...aims.filter((aim) => aim !== current)] : aims;
    return ordered.map((aim) => {
      const { focusedAt: _f, ...rest } = aim;
      return { ...rest, current: aim === current };
    });
  }
}

function journeyOrder(
  a: Journey,
  aPosition: number | null,
  b: Journey,
  bPosition: number | null,
): number {
  if (a.setAsideAt !== null || b.setAsideAt !== null) {
    if (a.setAsideAt === null) return -1;
    if (b.setAsideAt === null) return 1;
    return b.setAsideAt - a.setAsideAt || a.id.localeCompare(b.id);
  }
  if (aPosition !== bPosition) {
    if (aPosition === null) return 1;
    if (bPosition === null) return -1;
    return aPosition - bPosition;
  }
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}

function outcomeFor(didGoal: number | null, status: string | null): Outcome {
  if (didGoal === 1) return 'did-it';
  if (didGoal === 0) return 'didnt';
  if (status === 'active') return 'waiting';
  return 'no-answer';
}
