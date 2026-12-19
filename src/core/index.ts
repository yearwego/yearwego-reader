import { unsealArchive, type ArchiveFile, type ProgressCallback, type UnsealedArchive } from './archive';
import { decryptRecordingFile, type AudioResult, type DecryptedAudio } from './audio';
import { asString, BackupDatabase, isNewerSchema, type SqlLoader } from './database';
import { wipe } from './crypto';
import { ReaderError } from './errors';
import { clockFor, type Clock } from './clock';
import { buildExport } from './export';
import { KeyRing, unlockRootKey } from './keys';
import { everyEntry, LogbookBuilder, type Entry, type Logbook } from './logbook';
import type { IntegrityReport } from './manifest';
import { couldNotOpen, type Unopened } from './unopened';
import { readEntryOrNull, type ZipEntries } from './zip';

export { decryptChunkedRecording, decryptRecordingFile } from './audio';
export type { AudioResult, DecryptedAudio } from './audio';
export { unsealArchive } from './archive';
export type { ArchiveFile, ProgressCallback, ProgressStep, UnsealedArchive } from './archive';
export type { SqlLoader } from './database';
export { ReaderError } from './errors';
export type { ReaderErrorCode } from './errors';
export { clockFor, longDay, shortDay, zoneSentence } from './clock';
export type { Clock } from './clock';
export { byDate, HOLDS_MORE, outcomeWords } from './export';
export type { DateGroup } from './export';
export { everyEntry } from './logbook';
export type { Aim, Day, Entry, Journey, Logbook, Outcome, Week } from './logbook';
export {
  A_COUNT,
  countLine,
  countTotal,
  countValue,
  dailyGoal,
  entryValue,
  pastGoalLine,
  routineLines,
} from './count-words';
export type { Count, CountEntry, CountFormat, CountKind, MilestoneCount, PastGoal } from './counts';
export { A_STEP, dayStepValue, stepName } from './routine';
export type { RoutineDay, RoutineDayStep, RoutineStep } from './routine';
export type { Unopened } from './unopened';
export { coverPhotoPosition } from './photos';
export { answerLabel, CHECK_IN_QUESTION } from './prompts';
export type { Photo } from './photos';
export type { IntegrityProblem, IntegrityReport } from './manifest';

export type BackupInfo = {
  createdAt: string | null;
  appVersion: string | null;
  device: string | null;
};

/** `extras` are finished recordings shown nowhere else: an earlier take of a milestone said again, an
 *  extra take. */
export type OpenedBackup = Logbook & {
  info: BackupInfo;
  integrity: IntegrityReport;
  /** Days and times as the phone had them. */
  clock: Clock;
  /** Everything in it that didn't open. */
  couldNotOpen: Unopened[];
  /** It holds something from a newer app that this reader has no name for. */
  holdsMore: boolean;
  /** Reads the recording from the backup only now, so nothing waits in memory unplayed. */
  decryptAudio: (entry: Entry) => Promise<AudioResult>;
  /** The zip to download, written a file at a time into a Blob. */
  exportAll: () => Promise<Blob>;
  close: () => void;
};

/** The app saves cover photos as JPEGs at most 1,600 pixels on a side. */
const MAX_PHOTO_BYTES = 16 * 1024 * 1024;

/** Photos are few and small, and the Logbook shows them all, so the ones the database names are
 *  read up front. */
async function readPhotoFiles(db: BackupDatabase, entries: ZipEntries): Promise<Map<string, Uint8Array>> {
  const paths = new Set<string>();
  for (const row of db.all('SELECT src FROM photos')) {
    const src = asString(row.src);
    if (src) paths.add(`photos/${src.split('/').pop()}`);
  }
  const files = new Map<string, Uint8Array>();
  for (const path of paths) {
    const entry = entries.get(path);
    if (!entry || Math.max(entry.size, entry.compressedSize) > MAX_PHOTO_BYTES) continue;
    const bytes = await readEntryOrNull(entry);
    if (bytes) files.set(path, bytes);
  }
  return files;
}

/** Second step: open the database and unlock the words with the passphrase that opened the archive. */
export async function unlockBackup(
  archive: UnsealedArchive,
  { loadSql, onProgress = () => {} }: { loadSql: SqlLoader; onProgress?: ProgressCallback },
): Promise<OpenedBackup> {
  const passphrase = archive.passphrase;
  archive.passphrase = '';
  await onProgress('opening-database');
  const databasePath =
    archive.manifest?.database?.filename ??
    [...archive.entries.keys()].find((path) => path.endsWith('.yearwego.backup.db')) ??
    null;
  const databaseEntry = databasePath ? archive.entries.get(databasePath) : undefined;
  if (!databaseEntry) throw new ReaderError('damaged', 'The backup has no database.');
  const databaseBytes = await readEntryOrNull(databaseEntry);
  if (!databaseBytes) throw new ReaderError('damaged', 'The backup’s database can’t be read.');
  const db = await BackupDatabase.open(loadSql, databaseBytes);

  let rootKey: Uint8Array | null = null;
  let keys: KeyRing | null = null;
  try {
    await onProgress('unlocking-words');
    rootKey = unlockRootKey(db, passphrase, archive.manifest?.encryption?.crypto_key_backup_id ?? null);
    await onProgress('reading-words');
    keys = new KeyRing(db, rootKey);
    const { entries, manifest, integrity } = archive;
    const backup = await readBackup({ entries, manifest, integrity }, db, keys);
    await onProgress('done');
    return backup;
  } catch (error) {
    keys?.wipe();
    wipe(rootKey);
    db.close();
    throw isNewerSchema(error) ? new ReaderError('unsupported-version', String(error)) : error;
  }
}

async function readBackup(
  archive: Pick<UnsealedArchive, 'entries' | 'manifest' | 'integrity'>,
  db: BackupDatabase,
  keys: KeyRing,
): Promise<OpenedBackup> {
  const clock = clockFor(archive.manifest?.created_at ?? null);
  const builder = new LogbookBuilder(db, keys, archive.entries, await readPhotoFiles(db, archive.entries), clock.day);
  const aims = builder.aims();
  const routine = builder.routine(aims);
  const routineDays = builder.routineDays(routine);
  const counts = builder.counts(routine);
  const days = builder.days();
  const journeys = builder.journeys();
  const weeks = builder.weeks();
  const listed = new Set(
    everyEntry({ aims, days, journeys, weeks, extras: [] }).map(({ entry }) => entry.recordingId),
  );
  const extras = builder.extras(listed);
  const book: Logbook = { aims, routine, routineDays, counts, days, journeys, weeks, extras };
  const holdsMore = db.holdsMore();

  const decryptAudio = async (entry: Entry): Promise<AudioResult> => {
    if (!entry.audioPath) return { ok: false, reason: 'not-ours' };
    const file = archive.entries.get(entry.audioPath);
    const bytes = file ? await readEntryOrNull(file) : null;
    const key = keys.dataKey(entry.cryptoKeyId);
    if (!bytes || !key) return { ok: false, reason: 'damaged' };
    return decryptRecordingFile({
      bytes,
      key,
      recordingId: entry.recordingId,
      cryptoKeyId: entry.cryptoKeyId,
    });
  };

  let closed = false;
  const stopIfClosed = () => {
    if (closed) throw new Error('The backup was closed.');
  };

  const info: BackupInfo = {
    createdAt: archive.manifest?.created_at ?? null,
    appVersion: archive.manifest?.app?.version ?? null,
    device: archive.manifest?.device?.model ?? null,
  };

  return {
    info,
    integrity: archive.integrity,
    clock,
    ...book,
    couldNotOpen: couldNotOpen(book),
    holdsMore,
    decryptAudio,
    exportAll: async () => {
      stopIfClosed();
      const file = await buildExport({
        backupCreatedAt: info.createdAt,
        appVersion: info.appVersion,
        clock,
        ...book,
        holdsMore,
        problems: archive.integrity.problems,
        decryptAudio: async (entry): Promise<DecryptedAudio | null> => {
          stopIfClosed();
          const result = await decryptAudio(entry);
          stopIfClosed();
          return result.ok ? result.audio : null;
        },
      });
      stopIfClosed();
      return file;
    },
    close: () => {
      closed = true;
      keys.wipe();
      for (const photo of [...builder.photos.journeys.values(), ...builder.photos.milestones.values()]) {
        photo.jpeg?.fill(0);
      }
      db.close();
    },
  };
}

/** Both steps with one passphrase. */
export async function openBackup(
  files: ArchiveFile[],
  passphrase: string,
  options: { loadSql: SqlLoader; onProgress?: ProgressCallback },
): Promise<OpenedBackup> {
  const archive = await unsealArchive(files, passphrase, options.onProgress);
  return unlockBackup(archive, options);
}
