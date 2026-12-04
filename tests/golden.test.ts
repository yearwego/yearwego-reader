import { unzipSync, zipSync } from 'fflate';
import sodium from 'libsodium-wrappers-sumo';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  countLine,
  coverPhotoPosition,
  openBackup,
  ReaderError,
  unlockBackup,
  unsealArchive,
  type OpenedBackup,
  type UnsealedArchive,
} from '../src/core';
import { ready } from '../src/core/crypto';
import { localDate } from '../src/core/export';
import {
  archiveKey,
  asFile,
  concat,
  exported,
  fixture,
  fixtureBytes,
  GOLDEN,
  GOLDEN_COUNTS,
  GOLDEN_PHOTOS,
  GOLDEN_NO_MILESTONES,
  GOLDEN_SECOND_PASSPHRASE,
  GOLDEN_SEPARATE_NONCES,
  innerFiles,
  loadSql,
  resealWith,
  sealStream,
  vectors,
  withSealed,
} from './helpers';

const PASSPHRASE = 'test';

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

    expect(missed!.checkInQuestion).toBe('Did you do it?');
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
    expect(names).toContain(`recordings/${localDate(done.createdAt)}-intention.aac`);
    expect(names).toContain(`recordings/${localDate(done.createdAt)}-proud.aac`);
    expect(names).toContain(`recordings/${localDate(backup.aims[0]!.createdAt)}-headed.aac`);
    expect(names.filter((name) => name.startsWith('recordings/'))).toHaveLength(4);

    const markdown = new TextDecoder().decode(files['logbook.md']);
    expect(markdown).toContain('## Where you’re headed');
    expect(markdown).toContain('> Ran the whole thing without stopping.');
    expect(markdown).toContain('**Did you do it?** Didn’t');

    const json = JSON.parse(new TextDecoder().decode(files['logbook.json']));
    expect(json.format).toBe('yearwego-logbook');
    expect(json.days).toHaveLength(4);
    expect(json.days[3].outcome).toBe('did-it');
    expect(json.days[3].intention.recording).toBe(`recordings/${localDate(done.createdAt)}-intention.aac`);
    expect(json.whereYoureHeaded[0].current).toBe(true);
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
    await expectReaderError(unsealArchive([asFile('y.zip', new Uint8Array([0x50, 0x4b, 3, 4]))], PASSPHRASE), 'not-a-backup');
  });

  it('refuses a newer format without trying the passphrase', async () => {
    const outer = unzipSync(fixtureBytes(GOLDEN));
    const headerName = Object.keys(outer).find((name) => name.endsWith('.header.json'))!;
    const header = JSON.parse(new TextDecoder().decode(outer[headerName]));
    outer[headerName] = new TextEncoder().encode(JSON.stringify({ ...header, backupFormatVersion: 2 }));
    await expectReaderError(unsealArchive([asFile(GOLDEN, zipSync(outer))], PASSPHRASE), 'unsupported-version');
  });
});

describe('an archive from before the milestones table', () => {
  let backup: OpenedBackup;

  beforeAll(async () => {
    backup = await openBackup([fixture(GOLDEN_NO_MILESTONES)], PASSPHRASE, { loadSql });
  });

  it('rebuilds where you’re headed from the aim sessions', () => {
    expect(backup.aims).toHaveLength(2);
    expect(backup.aims[0]!.closedAt).toBeNull();
    expect(backup.aims[1]!.reachedAt).not.toBeNull();
    expect(backup.aims[1]!.closedAt).toBe(backup.aims[0]!.createdAt);
    expect(backup.aims[1]!.entry.text).toBe('I want to run a 5K without stopping.');
  });

  it('reads an older monthly session as a plain entry with its question', () => {
    const monthly = backup.days.find((day) => day.flow === 'compass')!;
    expect(monthly.checkInQuestion).toBe('Are you closer to what matters to you?');
    expect(monthly.outcome).toBe('did-it');
    expect(monthly.intention!.question).toBe('What matters to you in the next 30 days?');
    expect(monthly.answer!.question).toBe('What moved you closer? Call out your wins.');
    expect(backup.days).toHaveLength(5);
  });
});

describe('an archive whose words are locked with an earlier passphrase', () => {
  it('opens the archive, then asks for the earlier passphrase', async () => {
    const archive = await unsealArchive([fixture(GOLDEN_SECOND_PASSPHRASE)], PASSPHRASE);
    await expectReaderError(unlockBackup(archive, { loadSql }), 'earlier-passphrase-needed');
    await expectReaderError(
      unlockBackup(archive, { loadSql, passphrase: 'WRONG' }),
      'earlier-passphrase-needed',
    );
    const backup = await unlockBackup(archive, { loadSql, passphrase: 'old-test' });
    expect(backup.days).toHaveLength(4);
    expect(backup.days[3]!.answer!.text).toBe('Ran the whole thing without stopping.');
    backup.close();
  });
});

describe('backups from before the app packed each nonce into its sealed value', () => {
  let packed: OpenedBackup;
  let separate: OpenedBackup;

  beforeAll(async () => {
    packed = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
    separate = await openBackup([fixture(GOLDEN_SEPARATE_NONCES)], PASSPHRASE, { loadSql });
  });

  it('keep the nonce columns, which the packed golden no longer has', async () => {
    const columnsOf = async (name: string, table: string) => {
      const archive = await unsealArchive([fixture(name)], PASSPHRASE);
      const SQL = await loadSql();
      const dbPath = [...archive.entries.keys()].find((path) => path.endsWith('.yearwego.backup.db'))!;
      const db = new SQL.Database(await archive.entries.get(dbPath)!.read());
      const columns = db.exec(`PRAGMA table_info(${table})`)[0]!.values.map((row) => String(row[1]));
      db.close();
      return columns;
    };
    expect(await columnsOf(GOLDEN_SEPARATE_NONCES, 'transcripts')).toContain('text_nonce');
    expect(await columnsOf(GOLDEN_SEPARATE_NONCES, 'crypto_keys')).toContain('nonce');
    expect(await columnsOf(GOLDEN, 'transcripts')).not.toContain('text_nonce');
    expect(await columnsOf(GOLDEN, 'crypto_keys')).not.toContain('nonce');
    expect(await columnsOf(GOLDEN, 'crypto_key_backups')).not.toContain('nonce');
  });

  it('read the same words, answers, and recordings in either layout', async () => {
    const words = (backup: OpenedBackup) => ({
      aims: backup.aims.map((aim) => aim.entry.text),
      days: backup.days.map((day) => [day.outcome, day.intention?.text ?? null, day.answer?.text ?? null]),
      problems: backup.days.map((day) => day.intention?.textProblem ?? null),
    });
    expect(words(separate)).toEqual(words(packed));
    expect(separate.integrity.ok).toBe(true);
    const result = await separate.decryptAudio(separate.days[3]!.intention!);
    expect(result.ok).toBe(true);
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
      'Miles run · 19.5 mi so far · goal 200 mi',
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
    expect(markdown).toContain('- Miles run · 19.5 mi so far · goal 200 mi');
    expect(markdown).toContain('  - 2026-10-26: +3 mi, at your check-in');
    const jsonName = Object.keys(files).find((name) => name.endsWith('.json'))!;
    const json = JSON.parse(new TextDecoder().decode(files[jsonName]));
    expect(json.whereYoureHeaded[0].counts[1]).toMatchObject({
      name: 'Mile time',
      kind: 'check-it',
      shown: 'Mile time · 10:18 latest · started 11:22 · goal 9:00',
    });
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

  it('keeps the focus point as near the middle as the photo’s edges allow', () => {
    const photo = { ...backup.aims[1]!.photo!, width: 4000, height: 1000 };
    expect(coverPhotoPosition({ ...photo, focusX: 0.5 }, 16 / 9)).toEqual({ x: 50, y: 50 });
    expect(coverPhotoPosition({ ...photo, focusX: 0 }, 16 / 9)).toEqual({ x: 0, y: 50 });
    expect(coverPhotoPosition({ ...photo, focusX: 0.25 }, 16 / 9).x).toBeGreaterThan(0);
    expect(coverPhotoPosition({ ...photo, width: 1000, height: 4000, focusY: 1 }, 16 / 9)).toEqual({ x: 50, y: 100 });
  });
});

describe('an archive from before cover photos', () => {
  it('opens with no photos', async () => {
    const opened = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
    expect(opened.aims.every((aim) => aim.photo === null)).toBe(true);
    opened.close();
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

  it('refuses a stream cut short, chunks out of order, and bytes after the final chunk', async () => {
    const sealed = sealInSmallChunks();
    const chunks = chunksOf(sealed);
    const [, second, third] = chunks;
    const last = chunks.at(-1)!;
    const broken = [
      sealed.slice(0, last.start),
      sealed.slice(0, last.end - 3),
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
      await expectReaderError(refused, 'not-a-backup');
      await expect(refused).rejects.toMatchObject({ detail: expect.stringContaining('in one piece') });
    }
  });

  it('refuses a stream from a newer version, whatever the passphrase', async () => {
    const sealed = sealInSmallChunks();
    sealed[4] = 2;
    await expectReaderError(unsealArchive([withSealed(GOLDEN, sealed)], 'not-the-passphrase'), 'unsupported-version');
  });
});
