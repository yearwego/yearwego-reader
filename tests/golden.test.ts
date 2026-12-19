import { readdirSync, readFileSync } from 'node:fs';
import { unzipSync, zipSync } from 'fflate';
import sodium from 'libsodium-wrappers-sumo';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  countLine,
  coverPhotoPosition,
  openBackup,
  ReaderError,
  unlockBackup,
  unsealArchive,
  zoneSentence,
  type OpenedBackup,
  type UnsealedArchive,
} from '../src/core';
import { ready } from '../src/core/crypto';
import { BackupDatabase, READ_TABLES, type SqlLoader } from '../src/core/database';
import {
  archiveKey,
  asFile,
  concat,
  exported,
  fixture,
  fixtureBytes,
  GOLDEN,
  GOLDEN_ANDROID,
  GOLDEN_COUNTS,
  GOLDEN_PHOTOS,
  innerFiles,
  innerZipOf,
  loadSql,
  resealWith,
  sealStream,
  vectors,
  withDatabase,
  withSealed,
} from './helpers';

const PASSPHRASE = 'test';

/** Runs `run` as if this computer were set to `zone`. */
async function inZone<T>(zone: string, run: () => Promise<T>): Promise<T> {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

async function expectReaderError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(ReaderError);
  await expect(promise).rejects.toMatchObject({ code });
}

const backupOutcomes = ['waiting', 'no-answer', 'didnt', 'did-it'];

describe('the golden archive made by the app’s backup code', () => {
  let archive: UnsealedArchive;
  let backup: OpenedBackup;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
    backup = await unlockBackup(archive, { loadSql });
  });

  it('passes every integrity check', () => {
    expect(backup.integrity.problems).toEqual([]);
    expect(backup.integrity.ok).toBe(true);
    expect(backup.info.appVersion).toBe('1.0.0');
  });

  it('lists where you’re headed, newest first, with reached and replaced', () => {
    expect(backup.aims).toHaveLength(2);
    const [current, earlier] = backup.aims;
    expect(current!.closedAt).toBeNull();
    expect(current!.entry.typed).toBe(false);
    expect(current!.entry.question).toBe('I want…');
    expect(current!.entry.text).toBe('I want to run a half marathon this spring and cross the finish line.');
    expect(earlier!.entry.text).toBe('I want to run a 5K without stopping.');
    expect(earlier!.reachedAt).not.toBeNull();
    expect(earlier!.closedAt).toBe(current!.createdAt);
  });

  it('names each milestone’s journey from its sealed name', () => {
    expect(backup.aims.map((aim) => aim.journeyName)).toEqual(['Running', 'Running']);
  });

  it('rebuilds each day: intention, did you do it, and the answer', () => {
    expect(backup.days.map((day) => day.outcome)).toEqual(backupOutcomes);
    const [today, unanswered, missed, done] = backup.days;

    expect(today!.intention!.text).toBe('Today, I’ll run four easy miles and stretch after.');
    expect(today!.intention!.typed).toBe(true);
    expect(today!.answer).toBeNull();

    expect(unanswered!.intention!.typed).toBe(false);
    expect(unanswered!.intention!.text).toBeNull();
    expect(unanswered!.intention!.textProblem).toBe('not-transcribed');
    expect(unanswered!.intention!.audioInBackup).toBe(true);

    expect(missed!.answer!.question).toBe('What got in the way?');
    expect(missed!.answer!.text).toContain('Work ran late');

    expect(done!.intention!.question).toBe('Today, I’ll…');
    expect(done!.intention!.text).toBe('Today, I’ll run three miles before work.');
    expect(done!.answer!.question).toBe('What are you proud of?');
    expect(done!.answer!.text).toBe('Ran the whole thing without stopping.');
  });

  it('decrypts a recording to playable ADTS audio', async () => {
    const entry = backup.days[3]!.intention!;
    const result = await backup.decryptAudio(entry);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.audio.complete).toBe(true);
    expect(result.audio.bytes[0]).toBe(0xff);
    expect(result.audio.bytes[1]! & 0xf0).toBe(0xf0);
    expect(result.audio.durationMs).toBeGreaterThan(4000);
  });

  it('exports everything as one zip of audio, Markdown, and JSON', async () => {
    const files = await exported(backup);
    const names = Object.keys(files).sort();
    const done = backup.days[3]!;
    expect(names).toContain('logbook.md');
    expect(names).toContain('logbook.json');
    expect(names).toContain(`recordings/${backup.clock.day(done.createdAt)}-intention.aac`);
    expect(names).toContain(`recordings/${backup.clock.day(done.createdAt)}-proud.aac`);
    expect(names).toContain(`recordings/${backup.clock.day(backup.aims[0]!.createdAt)}-headed.aac`);
    expect(names.filter((name) => name.startsWith('recordings/'))).toHaveLength(4);

    const markdown = new TextDecoder().decode(files['logbook.md']);
    expect(markdown).toContain('## Where you’re headed');
    expect(markdown).toContain('## Journeys');
    expect(markdown).toContain(zoneSentence(backup.clock));
    expect(markdown).toContain('> Ran the whole thing without stopping.');
    expect(markdown).toContain('**Did you do it?** Didn’t');

    const json = JSON.parse(new TextDecoder().decode(files['logbook.json']));
    expect(json.format).toBe('yearwego-logbook');
    expect(json.backup.timeZone).toBe(backup.clock.zone);
    expect(json.days).toHaveLength(4);
    expect(json.days[3].outcome).toBe('did-it');
    expect(json.days[3].intention.recording).toBe(`recordings/${backup.clock.day(done.createdAt)}-intention.aac`);
    expect(json.whereYoureHeaded[0].current).toBe(true);
  });

  it('gives every day its own date, and the download the same names, in any zone', async () => {
    const seen = [];
    for (const zone of ['Pacific/Auckland', 'America/Los_Angeles', 'America/New_York']) {
      seen.push(
        await inZone(zone, async () => {
          const opened = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
          const labels = opened.days.map((day) => opened.clock.longDate(day.createdAt));
          const names = Object.keys(await exported(opened)).sort();
          opened.close();
          return { labels, names };
        }),
      );
    }
    const [auckland, ...others] = seen;
    expect(new Set(auckland!.labels).size).toBe(auckland!.labels.length);
    for (const other of others) expect(other).toEqual(auckland);
  });

  it('accepts the two files of an archive something already unzipped', async () => {
    const outer = unzipSync(fixtureBytes(GOLDEN));
    const loose = Object.entries(outer).map(([name, bytes]) => asFile(name, bytes));
    const opened = await openBackup(loose, PASSPHRASE, { loadSql });
    expect(opened.days).toHaveLength(4);
    opened.close();
  });

  it('says plainly when the passphrase is wrong', async () => {
    await expectReaderError(unsealArchive([fixture(GOLDEN)], 'not-the-passphrase'), 'wrong-passphrase');
  });

  it('cannot tell a damaged first chunk from a wrong passphrase, and says both', async () => {
    const outer = unzipSync(fixtureBytes(GOLDEN));
    const sealedName = Object.keys(outer).find((name) => name.endsWith('.encrypted'))!;
    outer[sealedName]![100] = outer[sealedName]![100]! ^ 0xff;
    await expectReaderError(unsealArchive([asFile(GOLDEN, zipSync(outer))], PASSPHRASE), 'wrong-passphrase');
  });

  it('reports a tampered recording and refuses its audio, but still shows everything else', async () => {
    const target = backup.days[3]!.intention!.audioPath!;
    const tampered = await resealWith(GOLDEN, archive, (inner) => {
      const bytes = inner[target]!.slice();
      bytes[40] = bytes[40]! ^ 0x01;
      inner[target] = bytes;
    });
    const opened = await openBackup([tampered], PASSPHRASE, { loadSql });
    expect(opened.integrity.ok).toBe(false);
    expect(opened.integrity.problems).toContainEqual({ kind: 'entry-checksum', path: target });
    expect(opened.days).toHaveLength(4);
    expect(opened.days[3]!.intention!.text).toBe('Today, I’ll run three miles before work.');
    expect(await opened.decryptAudio(opened.days[3]!.intention!)).toEqual({ ok: false, reason: 'damaged' });
    expect((await opened.decryptAudio(opened.days[3]!.answer!)).ok).toBe(true);
    opened.close();
  });

  it('plays a truncated recording as far as it goes', async () => {
    const target = backup.days[3]!.answer!.audioPath!;
    const truncated = await resealWith(GOLDEN, archive, (inner) => {
      inner[target] = inner[target]!.slice(0, inner[target]!.length - 30);
    });
    const opened = await openBackup([truncated], PASSPHRASE, { loadSql });
    expect(opened.integrity.problems).toContainEqual({ kind: 'entry-size', path: target });
    const result = await opened.decryptAudio(opened.days[3]!.answer!);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.audio.complete).toBe(false);
      expect(result.audio.bytes.length).toBeGreaterThan(0);
    }
    opened.close();
  });

  it('refuses a file that is not a backup', async () => {
    const notBackup = asFile('photos.zip', zipSync({ 'a.txt': new TextEncoder().encode('hi') }));
    await expectReaderError(unsealArchive([notBackup], PASSPHRASE), 'not-a-backup');
    await expectReaderError(unsealArchive([asFile('x.zip', new Uint8Array([1, 2, 3]))], PASSPHRASE), 'not-a-backup');
    await expectReaderError(unsealArchive([asFile('y.zip', new Uint8Array([0x50, 0x4b, 3, 4]))], PASSPHRASE), 'incomplete');
  });

  it('says a file that didn’t finish copying is incomplete', async () => {
    const bytes = fixtureBytes(GOLDEN);
    for (const length of [bytes.length - 1, bytes.length - 100, Math.floor(bytes.length / 2)]) {
      await expectReaderError(unsealArchive([asFile(GOLDEN, bytes.slice(0, length))], PASSPHRASE), 'incomplete');
    }
  });

  it('asks for both files when given one', async () => {
    const outer = unzipSync(fixtureBytes(GOLDEN));
    const named = (suffix: string) => {
      const name = Object.keys(outer).find((entry) => entry.endsWith(suffix))!;
      return asFile(name, outer[name]!);
    };
    await expectReaderError(unsealArchive([named('.yearwego.data.encrypted')], PASSPHRASE), 'needs-both-files');
    await expectReaderError(unsealArchive([named('.yearwego.header.json')], PASSPHRASE), 'needs-both-files');
    const notes = asFile('notes.json', new TextEncoder().encode('{}'));
    await expectReaderError(unsealArchive([notes], PASSPHRASE), 'not-a-backup');
  });

  it('says a loose sealed file cut short is incomplete', async () => {
    const outer = unzipSync(fixtureBytes(GOLDEN));
    const loose = Object.entries(outer).map(([name, bytes]) =>
      asFile(name, name.endsWith('.yearwego.data.encrypted') ? bytes.slice(0, bytes.length - 30) : bytes),
    );
    await expectReaderError(unsealArchive(loose, PASSPHRASE), 'incomplete');
  });

  it('stops the open when the file can’t be read', async () => {
    const refusing = {
      size: fixtureBytes(GOLDEN).length,
      slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }),
    } as unknown as Blob;
    await expectReaderError(unsealArchive([{ name: GOLDEN, blob: refusing }], PASSPHRASE), 'unreadable-file');
  });

  it('stops the download when a recording can’t be read', async () => {
    const opened = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
    const refused = vi
      .spyOn(Blob.prototype, 'arrayBuffer')
      .mockRejectedValue(new DOMException('gone', 'NotReadableError'));
    try {
      await expectReaderError(opened.exportAll(), 'unreadable-file');
    } finally {
      refused.mockRestore();
      opened.close();
    }
  });

  it('refuses a newer format without trying the passphrase', async () => {
    const outer = unzipSync(fixtureBytes(GOLDEN));
    const headerName = Object.keys(outer).find((name) => name.endsWith('.header.json'))!;
    const header = JSON.parse(new TextDecoder().decode(outer[headerName]));
    outer[headerName] = new TextEncoder().encode(JSON.stringify({ ...header, backupFormatVersion: 2 }));
    await expectReaderError(unsealArchive([asFile(GOLDEN, zipSync(outer))], PASSPHRASE), 'unsupported-version');
  });
});

describe('the key row (spec §7.1)', () => {
  let archive: UnsealedArchive;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
  });

  const unlockChanged = async (statement: string) => {
    const changed = await withDatabase(GOLDEN, archive, (run) => run(statement));
    return unlockBackup(await unsealArchive([changed], PASSPHRASE), { loadSql });
  };

  it('finds the active root key’s row when the manifest names another', async () => {
    const opened = await unlockChanged(`UPDATE crypto_key_backups SET id = 'not-the-manifest-row'`);
    expect(opened.days[3]!.answer!.text).toBe('Ran the whole thing without stopping.');
    opened.close();
  });

  it('calls a backup damaged when its key row is gone or won’t open with its passphrase', async () => {
    await expectReaderError(unlockChanged('DELETE FROM crypto_key_backups'), 'damaged');
    await expectReaderError(unlockChanged('UPDATE crypto_key_backups SET kdf_salt = randomblob(16)'), 'damaged');
  });

  it('refuses a key row with other key-stretching settings', async () => {
    await expectReaderError(
      unlockChanged(
        `UPDATE crypto_key_backups SET kdf_params_json = '{"keyLength":32,"opsLimit":4,"memLimit":268435456,"algorithm":2}'`,
      ),
      'damaged',
    );
  });
});

describe('the database’s tables', () => {
  let archive: UnsealedArchive;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
  });

  const unlockChanged = async (statements: string) => {
    const changed = await withDatabase(GOLDEN, archive, (run) => run(statements));
    return unlockBackup(await unsealArchive([changed], PASSPHRASE), { loadSql });
  };

  it('refuses a database where a table is a view', async () => {
    await expectReaderError(
      unlockChanged('ALTER TABLE sessions RENAME TO sessions_kept; CREATE VIEW sessions AS SELECT * FROM sessions_kept'),
      'damaged',
    );
  });

  it('refuses a database with a generated column', async () => {
    await expectReaderError(
      unlockChanged('ALTER TABLE recordings ADD COLUMN extra BLOB GENERATED ALWAYS AS (zeroblob(16)) VIRTUAL'),
      'damaged',
    );
  });

  it('opens with trusted schema off', async () => {
    const files = await innerFiles(archive);
    const path = Object.keys(files).find((name) => name.endsWith('.yearwego.backup.db'))!;
    const db = await BackupDatabase.open(loadSql, files[path]!);
    expect(db.all('PRAGMA trusted_schema')).toEqual([{ trusted_schema: 0 }]);
    db.close();
  });

  it('lists every table the reader reads', () => {
    const folder = new URL('../src/core/', import.meta.url);
    const read = new Set<string>();
    for (const file of readdirSync(folder).filter((name) => name.endsWith('.ts'))) {
      const source = readFileSync(new URL(file, folder), 'utf8');
      for (const [, table] of source.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)/g)) {
        if (table !== 'sqlite_master') read.add(table!);
      }
    }
    expect([...read].sort()).toEqual([...READ_TABLES].sort());
  });
});

describe('the passphrase', () => {
  beforeAll(ready);

  it('clears the passphrase once the words are unlocked', async () => {
    const archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
    const opened = await unlockBackup(archive, { loadSql });
    expect(archive.passphrase).toBe('');
    opened.close();

    const noKeyRow = await withDatabase(GOLDEN, archive, (run) => run('DELETE FROM crypto_key_backups'));
    const refused = await unsealArchive([noKeyRow], PASSPHRASE);
    await expectReaderError(unlockBackup(refused, { loadSql }), 'damaged');
    expect(refused.passphrase).toBe('');
  });
});

describe('a golden archive with counts (spec §10.6)', () => {
  let backup: OpenedBackup;

  beforeAll(async () => {
    await ready();
    backup = await openBackup([fixture(GOLDEN_COUNTS)], PASSPHRASE, { loadSql });
  });

  it('passes every integrity check', () => {
    expect(backup.integrity.problems).toEqual([]);
  });

  it('opens the sealed journey name beside the counts, each under its own key', () => {
    const [current] = backup.aims;
    expect(backup.aims.map((aim) => aim.journeyName)).toEqual(['Running', 'Running']);
    expect(current!.counts.every((count) => !count.unreadable)).toBe(true);
  });

  it('reads the half marathon’s counts: miles added up, and a mile time checked', () => {
    const [current, earlier] = backup.aims;
    expect(earlier!.counts).toEqual([]);
    expect(current!.counts.map((count) => countLine(count))).toEqual([
      'Miles run · 19.5 mi so far · started at 12 mi · goal 200 mi',
      'Mile time · 10:18 latest · started 11:22 · goal 9:00',
    ]);
    const [miles, mileTime] = current!.counts;
    expect(miles!.unreadable).toBe(false);
    expect(miles!.entries.map((entry) => [entry.day, entry.fromCheckIn])).toEqual([
      ['2026-10-26', true],
      ['2026-10-28', false],
    ]);
    expect(mileTime!.kind).toBe('check');
    expect(mileTime!.entries).toHaveLength(2);
  });

  it('exports each count with its entries', async () => {
    const files = await exported(backup);
    const markdownName = Object.keys(files).find((name) => name.endsWith('.md'))!;
    const markdown = new TextDecoder().decode(files[markdownName]);
    expect(markdown).toContain('- Miles run · 19.5 mi so far · started at 12 mi · goal 200 mi');
    expect(markdown).toContain('### Miles run\n\n7.5 mi in all.');
    expect(markdown).toContain('\n- 2026-10-26: +3 mi, at your check-in');
    const jsonName = Object.keys(files).find((name) => name.endsWith('.json'))!;
    const json = JSON.parse(new TextDecoder().decode(files[jsonName]));
    expect(json.whereYoureHeaded[0].counts[1]).toMatchObject({
      name: 'Mile time',
      kind: 'check-it',
      shown: 'Mile time · 10:18 latest · started 11:22 · goal 9:00',
    });
  });

  it('counts the same days on a computer set to another time zone', async () => {
    const archive = await unsealArchive([fixture(GOLDEN_COUNTS)], PASSPHRASE);
    const noBaselineDay = await withDatabase(GOLDEN_COUNTS, archive, (run) =>
      run('UPDATE milestone_measures SET encrypted_baseline = NULL, baseline_day = NULL'),
    );
    for (const zone of ['Pacific/Auckland', 'America/Los_Angeles']) {
      const lines = await inZone(zone, async () => {
        const opened = await openBackup([noBaselineDay], PASSPHRASE, { loadSql });
        const shown = opened.aims[0]!.counts.map((count) => countLine(count));
        opened.close();
        return shown;
      });
      expect(lines[1], zone).toContain('started 11:22');
    }
  });

  it('never ends a count’s window before it starts', async () => {
    const archive = await unsealArchive([fixture(GOLDEN_COUNTS)], PASSPHRASE);
    const reachedEarly = await withDatabase(GOLDEN_COUNTS, archive, (run) =>
      run(`UPDATE milestones SET reached_at = ${Date.UTC(2026, 8, 30, 12)} WHERE reached_at IS NULL`),
    );
    const opened = await openBackup([reachedEarly], PASSPHRASE, { loadSql });
    const mileTime = opened.aims.find((aim) => aim.counts.length > 0)!.counts[1]!;
    expect(mileTime.baselineDay).toBe('2026-10-01');
    expect(mileTime.entries.map((entry) => entry.day)).toEqual(['2026-10-01']);
    opened.close();
  });
});

describe('a golden archive with cover photos (spec §8.3)', () => {
  let archive: UnsealedArchive;
  let backup: OpenedBackup;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN_PHOTOS)], PASSPHRASE);
    backup = await unlockBackup(archive, { loadSql });
  });

  it('passes every integrity check', () => {
    expect(backup.integrity.problems).toEqual([]);
    expect([...archive.entries.keys()].filter((path) => path.startsWith('photos/'))).toHaveLength(2);
  });

  it('shows the half marathon’s own photo, and the journey’s on the milestone without one', () => {
    const [current, earlier] = backup.aims;
    expect(current!.photo).toMatchObject({ of: 'milestone', focusX: 0.5, focusY: 0.5 });
    expect(earlier!.photo).toMatchObject({ of: 'journey', focusX: 0.25, focusY: 0.75 });
    const jpeg = sodium.from_hex(vectors().photo.jpeg_hex);
    expect(Array.from(current!.photo!.jpeg!)).toEqual(Array.from(jpeg));
    expect(Array.from(earlier!.photo!.jpeg!)).toEqual(Array.from(jpeg));
  });

  it('exports each photo once, named in the Markdown and the JSON', async () => {
    const files = await exported(backup);
    const covers = Object.keys(files).filter((name) => name.startsWith('covers/')).sort();
    expect(covers).toHaveLength(2);
    expect(covers.every((name) => /^covers\/\d{4}-\d{2}-\d{2}-(journey|milestone)\.jpg$/.test(name))).toBe(true);
    const markdown = new TextDecoder().decode(files['logbook.md']);
    expect(markdown).toMatch(/Cover photo: \[covers\/.+-milestone\.jpg\]/);
    expect(markdown).toMatch(/The journey’s cover photo: \[covers\/.+-journey\.jpg\]/);
    const json = JSON.parse(new TextDecoder().decode(files['logbook.json']));
    expect(json.whereYoureHeaded.map((aim: { photo: { of: string } }) => aim.photo.of)).toEqual([
      'milestone',
      'journey',
    ]);
  });

  it('saves a journey’s cover photo that no milestone shows', async () => {
    const unlinked = await withDatabase(GOLDEN_PHOTOS, archive, (run) => run('DELETE FROM journey_milestones'));
    const opened = await openBackup([unlinked], PASSPHRASE, { loadSql });
    expect(opened.aims.map((aim) => aim.photo?.of ?? null)).toEqual(['milestone', null]);
    const files = await exported(opened);
    const covers = Object.keys(files).filter((name) => name.startsWith('covers/'));
    expect(covers).toHaveLength(2);
    const markdown = new TextDecoder().decode(files['logbook.md']);
    const journeys = markdown.slice(markdown.indexOf('## Journeys'), markdown.indexOf('## Days'));
    expect(journeys).toMatch(/The journey’s cover photo: \[covers\/.+-journey\.jpg\]/);
    const json = JSON.parse(new TextDecoder().decode(files['logbook.json']));
    const journeyFiles = json.journeys.map((journey: { photo: { file: string } | null }) => journey.photo?.file);
    expect(journeyFiles).toContain(covers.find((name) => name.endsWith('-journey.jpg')));
    opened.close();
  });

  it('shows no photo, and says so, when its file is damaged', async () => {
    const damaged = await resealWith(GOLDEN_PHOTOS, archive, (inner) => {
      const path = Object.keys(inner).find((name) => name.startsWith('photos/'))!;
      const bytes = inner[path]!.slice();
      bytes[bytes.length - 1]! ^= 1;
      inner[path] = bytes;
    });
    const opened = await openBackup([damaged], PASSPHRASE, { loadSql });
    expect(opened.integrity.ok).toBe(false);
    const photos = opened.aims.map((aim) => aim.photo);
    expect(photos.every((photo) => photo !== null)).toBe(true);
    expect(photos.filter((photo) => photo!.jpeg === null)).not.toHaveLength(0);
    expect(opened.aims.map((aim) => aim.entry.text)).toEqual(backup.aims.map((aim) => aim.entry.text));
    opened.close();
  });

  it('reads only the photos the backup names', async () => {
    const extraPath = 'photos/extra.jpg.encrypted';
    const withExtra = await resealWith(GOLDEN_PHOTOS, archive, (inner) => {
      inner[extraPath] = new Uint8Array(64);
    });
    const unsealed = await unsealArchive([withExtra], PASSPHRASE);
    const extraRead = vi.spyOn(unsealed.entries.get(extraPath)!, 'read');
    const opened = await unlockBackup(unsealed, { loadSql });
    expect(extraRead).not.toHaveBeenCalled();
    expect(opened.aims.every((aim) => aim.photo?.jpeg)).toBe(true);
    opened.close();
  });

  it.each(['size', 'compressedSize'] as const)('skips a photo file larger than a cover photo (%s)', async (field) => {
    const unsealed = await unsealArchive([fixture(GOLDEN_PHOTOS)], PASSPHRASE);
    const [path, entry] = [...unsealed.entries].find(([name]) => name.startsWith('photos/'))!;
    const largeRead = vi.spyOn(entry, 'read');
    unsealed.entries.set(path, { ...entry, [field]: 17 * 1024 * 1024, read: largeRead });
    const opened = await unlockBackup(unsealed, { loadSql });
    expect(largeRead).not.toHaveBeenCalled();
    const photos = opened.aims.map((aim) => aim.photo!);
    expect(photos.filter((photo) => photo.jpeg === null).length).toBeGreaterThan(0);
    expect(photos.filter((photo) => photo.jpeg !== null).length).toBeGreaterThan(0);
    opened.close();
  });

  it('keeps the focus point as near the middle as the photo’s edges allow', () => {
    const photo = { ...backup.aims[1]!.photo!, width: 4000, height: 1000 };
    expect(coverPhotoPosition({ ...photo, focusX: 0.5 }, 16 / 9)).toEqual({ x: 50, y: 50 });
    expect(coverPhotoPosition({ ...photo, focusX: 0 }, 16 / 9)).toEqual({ x: 0, y: 50 });
    expect(coverPhotoPosition({ ...photo, focusX: 0.25 }, 16 / 9).x).toBeGreaterThan(0);
    expect(coverPhotoPosition({ ...photo, width: 1000, height: 4000, focusY: 1 }, 16 / 9)).toEqual({ x: 50, y: 100 });
  });
});

describe('a backup with no photos', () => {
  it('opens with no photos', async () => {
    const opened = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
    expect(opened.aims.every((aim) => aim.photo === null)).toBe(true);
    opened.close();
  });
});

describe('a golden archive zipped as the Android app zips it (spec §5, §6)', () => {
  let archive: UnsealedArchive;
  let backup: OpenedBackup;
  let zippedOnIphone: OpenedBackup;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN_ANDROID)], PASSPHRASE);
    backup = await unlockBackup(archive, { loadSql });
    zippedOnIphone = await openBackup([fixture(GOLDEN_PHOTOS)], PASSPHRASE, { loadSql });
  });

  afterAll(() => {
    backup.close();
    zippedOnIphone.close();
  });

  it('holds an entry for each folder, after its files, and its names out of name order', () => {
    const outer = Object.keys(unzipSync(fixtureBytes(GOLDEN_ANDROID)));
    expect(outer.map((name) => name.replace(/^[\d_-]+/, ''))).toEqual([
      '.yearwego.header.json',
      '.yearwego.data.encrypted',
    ]);
    const inner = Object.keys(unzipSync(innerZipOf(GOLDEN_ANDROID, archive)));
    for (const folder of ['recordings/', 'photos/']) {
      const files = inner.filter((name) => name.startsWith(folder) && name !== folder);
      expect(files.length).toBeGreaterThan(0);
      expect(inner.indexOf(folder)).toBeGreaterThan(Math.max(...files.map((name) => inner.indexOf(name))));
    }
    expect(inner).not.toEqual([...inner].sort());
  });

  it('passes every integrity check, and reads no folder as a file', () => {
    expect(backup.integrity.problems).toEqual([]);
    expect(backup.integrity.ok).toBe(true);
    expect([...archive.entries.keys()].filter((path) => path.endsWith('/'))).toEqual([]);
    expect(archive.manifest?.device?.platform).toBe('android');
  });

  it('reads the same history, photos, and recordings as the archive zipped on an iPhone', async () => {
    expect(backup.aims.map((aim) => aim.entry.text)).toEqual(zippedOnIphone.aims.map((aim) => aim.entry.text));
    expect(backup.aims.map((aim) => aim.photo?.of)).toEqual(zippedOnIphone.aims.map((aim) => aim.photo?.of));
    expect(backup.days.map((day) => day.outcome)).toEqual(zippedOnIphone.days.map((day) => day.outcome));
    // A cover is named for the day the generator saved it.
    const names = async (opened: OpenedBackup) =>
      Object.keys(await exported(opened))
        .map((name) => name.replace(/^covers\/[\d-]+-/, 'covers/'))
        .sort();
    const files = await names(backup);
    expect(files).toEqual(await names(zippedOnIphone));
    expect(files.filter((name) => name.startsWith('recordings/'))).not.toHaveLength(0);
  });
});

describe('the inner zip sealed in chunks (spec §5.2)', () => {
  let archive: UnsealedArchive;
  let innerZip: Uint8Array;
  let key: Uint8Array;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
    innerZip = zipSync(await innerFiles(archive));
    key = archiveKey(archive);
  });

  /** 4 KiB a chunk, so the golden inner zip takes several; the app seals 1 MiB. */
  const sealInSmallChunks = () => sealStream(innerZip, key, archive.header.salt, 4096);

  const chunksOf = (sealed: Uint8Array) => {
    const view = new DataView(sealed.buffer, sealed.byteOffset, sealed.byteLength);
    const chunks: { start: number; end: number }[] = [];
    for (let at = 21; at < sealed.length; ) {
      const end = at + 5 + view.getUint32(at, true);
      chunks.push({ start: at, end });
      at = end;
    }
    return chunks;
  };

  it('opens a backup sealed in many chunks, its sealed file stored or deflated', async () => {
    const sealed = sealInSmallChunks();
    expect(chunksOf(sealed).length).toBeGreaterThan(3);
    for (const level of [0, 6] as const) {
      const opened = await openBackup([withSealed(GOLDEN, sealed, level)], PASSPHRASE, { loadSql });
      expect(opened.integrity.problems).toEqual([]);
      expect(opened.days.map((day) => day.outcome)).toEqual(backupOutcomes);
      opened.close();
    }
  });

  it('refuses a later chunk that doesn’t match its seal', async () => {
    const sealed = sealInSmallChunks();
    const [, second] = chunksOf(sealed);
    sealed[second!.start + 10]! ^= 1;
    await expectReaderError(unsealArchive([withSealed(GOLDEN, sealed)], PASSPHRASE), 'damaged');
  });

  it('calls a stream cut short incomplete, and chunks out of order or bytes after the final chunk damaged', async () => {
    const sealed = sealInSmallChunks();
    const chunks = chunksOf(sealed);
    const [, second, third] = chunks;
    const last = chunks.at(-1)!;
    for (const bytes of [sealed.slice(0, last.start), sealed.slice(0, last.end - 3)]) {
      await expectReaderError(unsealArchive([withSealed(GOLDEN, bytes)], PASSPHRASE), 'incomplete');
    }
    const broken = [
      concat([
        sealed.slice(0, second!.start),
        sealed.slice(third!.start, third!.end),
        sealed.slice(second!.start, second!.end),
        sealed.slice(third!.end),
      ]),
      concat([sealed, new Uint8Array(5)]),
    ];
    for (const bytes of broken) {
      await expectReaderError(unsealArchive([withSealed(GOLDEN, bytes)], PASSPHRASE), 'damaged');
    }
  });

  it('refuses the one-piece seal of app builds up to 1.0.0 (20), whatever the passphrase', async () => {
    const nonce = sodium.randombytes_buf(24);
    const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      innerZip,
      `v1|backup.archive|1|${archive.header.salt}`,
      null,
      nonce,
      key,
    );
    const onePiece = concat([Uint8Array.from([0x59, 0x57, 0x47, 0x31, 0x01]), nonce, ciphertext]);
    for (const passphrase of [PASSPHRASE, 'not-the-passphrase']) {
      const refused = unsealArchive([withSealed(GOLDEN, onePiece)], passphrase);
      await expectReaderError(refused, 'older-backup');
      await expect(refused).rejects.toMatchObject({ detail: expect.stringContaining('in one piece') });
    }
  });

  it('refuses a stream from a newer version, whatever the passphrase', async () => {
    const sealed = sealInSmallChunks();
    sealed[4] = 2;
    await expectReaderError(unsealArchive([withSealed(GOLDEN, sealed)], 'not-the-passphrase'), 'unsupported-version');
  });
});

describe('when this computer runs out of memory', () => {
  it('says so when the passphrase step can’t get its memory', async () => {
    await ready();
    const real = sodium.crypto_pwhash;
    const refused = vi.spyOn(sodium, 'crypto_pwhash').mockImplementation(() => {
      throw new Error('invalid usage');
    });
    try {
      await expectReaderError(unsealArchive([fixture(GOLDEN)], PASSPHRASE), 'out-of-memory');
      refused.mockReset();
      refused.mockImplementationOnce(real).mockImplementation(() => {
        throw new Error('invalid usage');
      });
      await expectReaderError(openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql }), 'out-of-memory');
    } finally {
      refused.mockRestore();
    }
  });

  it('says so when the database can’t get its memory, and calls anything else damage', async () => {
    const loaderThrowing = (error: Error) =>
      (async () => ({
        Database: class {
          constructor() {
            throw error;
          }
        },
      })) as unknown as SqlLoader;
    await expectReaderError(
      BackupDatabase.open(loaderThrowing(new RangeError('Array buffer allocation failed')), new Uint8Array(1)),
      'out-of-memory',
    );
    await expectReaderError(
      BackupDatabase.open(loaderThrowing(new Error('file is not a database')), new Uint8Array(1)),
      'damaged',
    );
  });
});

describe('a backup from a newer app', () => {
  let archive: UnsealedArchive;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN_PHOTOS)], PASSPHRASE);
  });

  const unlockChanged = async (statement: string) => {
    const changed = await withDatabase(GOLDEN_PHOTOS, archive, (run) => run(statement));
    return unlockBackup(await unsealArchive([changed], PASSPHRASE), { loadSql });
  };

  it('asks for a newer reader when the database has a column it doesn’t know, and closes it', async () => {
    const closing = vi.spyOn(BackupDatabase.prototype, 'close');
    try {
      await expectReaderError(unlockChanged('ALTER TABLE photos RENAME COLUMN focus_x TO fx'), 'unsupported-version');
      expect(closing).toHaveBeenCalledTimes(1);
      await expectReaderError(
        unlockChanged('ALTER TABLE sessions RENAME COLUMN did_goal TO goal_done'),
        'unsupported-version',
      );
      expect(closing).toHaveBeenCalledTimes(2);
    } finally {
      closing.mockRestore();
    }
  });
});

describe('closing a backup', () => {
  it('stops a download that is still being made', async () => {
    await ready();
    const backup = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
    const pending = backup.exportAll();
    backup.close();
    await expect(pending).rejects.toThrow();
    await expect(backup.exportAll()).rejects.toThrow();
  });
});

describe('a recording with no words in it', () => {
  it('says no words were heard, on the page and in the download', async () => {
    await ready();
    const archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
    const silent = await withDatabase(GOLDEN, archive, (run) =>
      run(`UPDATE transcripts SET transcript_quality = 'empty'
           WHERE recording_id IN (SELECT id FROM recordings WHERE recording_type_id = 'celebration')`),
    );
    const backup = await openBackup([silent], PASSPHRASE, { loadSql });
    const answer = backup.days.find((day) => day.outcome === 'did-it')!.answer!;
    expect(answer.text).toBeNull();
    expect(answer.textProblem).toBe('no-words');

    const files = await exported(backup);
    const markdown = new TextDecoder().decode(files['logbook.md']);
    expect(markdown).toContain('_No words were heard._');
    expect(markdown).not.toContain('> Ran the whole thing without stopping.');
    const json = JSON.parse(new TextDecoder().decode(files['logbook.json']));
    const day = json.days.find((each: { outcome: string }) => each.outcome === 'did-it');
    expect(day.answer.textProblem).toBe('no-words');
    backup.close();
  });
});
