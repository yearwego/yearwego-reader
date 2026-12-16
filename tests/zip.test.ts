import { deflateSync, unzipSync } from 'fflate';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ReaderError } from '../src/core';
import { locateArchiveParts } from '../src/core/archive';
import { checksum, hash32, ready } from '../src/core/crypto';
import { verifyManifest } from '../src/core/manifest';
import { asReaderError, BlobBuilder, readEntryOrNull, readZip, ZipBuilder, ZipFormatError } from '../src/core/zip';
import { concat } from './helpers';

type Layout = {
  deflate?: boolean;
  /** Sizes of 0xFFFFFFFF in the directory and the real ones in a zip64 extra field, as the app's
   *  zip library writes every entry. */
  zip64Sizes?: boolean;
  /** A zip64 end record and locator, which a zip over 4 GB or 65,535 files needs. */
  zip64End?: boolean;
  localExtraBytes?: number;
  /** The uncompressed size written in both headers, in place of the real one. */
  recordedSize?: number;
};

function writeZip(files: Record<string, Uint8Array>, layout: Layout = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBytes = new TextEncoder().encode(name);
    const body = layout.deflate ? deflateSync(data) : data;
    const size = layout.recordedSize ?? data.length;
    const extraBytes = layout.localExtraBytes ?? 0;
    const local = new Uint8Array(30 + nameBytes.length + extraBytes);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, layout.deflate ? 8 : 0, true);
    localView.setUint32(18, body.length, true);
    localView.setUint32(22, size, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, extraBytes, true);
    local.set(nameBytes, 30);
    if (extraBytes >= 4) {
      localView.setUint16(30 + nameBytes.length, 0xcafe, true);
      localView.setUint16(32 + nameBytes.length, extraBytes - 4, true);
    }
    parts.push(local, body);

    const zip64Bytes = layout.zip64Sizes ? 20 : 0;
    const record = new Uint8Array(46 + nameBytes.length + zip64Bytes);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(8, 0x0800, true);
    view.setUint16(10, layout.deflate ? 8 : 0, true);
    view.setUint32(20, layout.zip64Sizes ? 0xffffffff : body.length, true);
    view.setUint32(24, layout.zip64Sizes ? 0xffffffff : size, true);
    view.setUint16(28, nameBytes.length, true);
    view.setUint16(30, zip64Bytes, true);
    view.setUint32(42, offset, true);
    record.set(nameBytes, 46);
    if (layout.zip64Sizes) {
      const at = 46 + nameBytes.length;
      view.setUint16(at, 0x0001, true);
      view.setUint16(at + 2, 16, true);
      view.setBigUint64(at + 4, BigInt(size), true);
      view.setBigUint64(at + 12, BigInt(body.length), true);
    }
    directory.push(record);
    offset += local.length + body.length;
  }

  const count = directory.length;
  const directoryBytes = concat(directory);
  const tail: Uint8Array[] = [];
  if (layout.zip64End) {
    const record = new Uint8Array(56);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x06064b50, true);
    view.setBigUint64(4, 44n, true);
    view.setBigUint64(24, BigInt(count), true);
    view.setBigUint64(32, BigInt(count), true);
    view.setBigUint64(40, BigInt(directoryBytes.length), true);
    view.setBigUint64(48, BigInt(offset), true);
    const locator = new Uint8Array(20);
    const locatorView = new DataView(locator.buffer);
    locatorView.setUint32(0, 0x07064b50, true);
    locatorView.setBigUint64(8, BigInt(offset + directoryBytes.length), true);
    locatorView.setUint32(16, 1, true);
    tail.push(record, locator);
  }
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, layout.zip64End ? 0xffff : count, true);
  endView.setUint16(10, layout.zip64End ? 0xffff : count, true);
  endView.setUint32(12, layout.zip64End ? 0xffffffff : directoryBytes.length, true);
  endView.setUint32(16, layout.zip64End ? 0xffffffff : offset, true);
  return concat([...parts, directoryBytes, ...tail, end]);
}

/** Bytes that don't compress, so a deflated copy is as large as they are. */
function noise(length: number, seed = 1): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed;
  for (let index = 0; index < length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[index] = state & 0xff;
  }
  return out;
}

const blobOf = (bytes: Uint8Array) => new Blob([bytes as BlobPart]);
/** `toEqual` walks a typed array element by element, far too slowly for megabytes. */
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

async function streamed(blob: Blob, path: string): Promise<Uint8Array> {
  const entry = (await readZip(blob, 'damaged')).get(path)!;
  const slices: Uint8Array[] = [];
  await entry.stream((bytes) => slices.push(bytes));
  return concat(slices);
}

describe('reading a zip from a Blob', () => {
  const files = {
    'manifest.json': new TextEncoder().encode('{"entries":[]}'),
    'recordings/a.aac.encrypted': noise(5000),
    'empty.txt': new Uint8Array(0),
  };

  it('reads stored and deflated entries, with sizes in the directory or in zip64 fields', async () => {
    for (const layout of [{}, { deflate: true }, { zip64Sizes: true }, { deflate: true, zip64Sizes: true, zip64End: true }]) {
      const entries = await readZip(blobOf(writeZip(files, layout)), 'damaged');
      expect([...entries.keys()]).toEqual(Object.keys(files));
      for (const [path, bytes] of Object.entries(files)) {
        expect(entries.get(path)!.size).toBe(bytes.length);
        expect(await entries.get(path)!.read()).toEqual(bytes);
      }
    }
  });

  it('reads an entry whose local header carries a long extra field', async () => {
    for (const deflate of [false, true]) {
      const zip = blobOf(writeZip(files, { deflate, localExtraBytes: 3000 }));
      expect(await (await readZip(zip, 'damaged')).get('recordings/a.aac.encrypted')!.read()).toEqual(
        files['recordings/a.aac.encrypted'],
      );
    }
  });

  it('streams a large entry a slice at a time, stored or deflated', async () => {
    const large = noise(9 * 1024 * 1024 + 123, 7);
    for (const deflate of [false, true]) {
      const zip = blobOf(writeZip({ 'large.bin': large }, { deflate, zip64Sizes: true }));
      expect(same(await streamed(zip, 'large.bin'), large)).toBe(true);
    }
  });

  it('calls a zip cut short damaged inside a backup, and incomplete as the chosen file', async () => {
    const zip = writeZip(files);
    const cut = blobOf(zip.slice(0, zip.length - 30));
    await expect(readZip(cut, 'damaged')).rejects.toMatchObject({ code: 'damaged' });
    await expect(readZip(cut, 'not-a-backup')).rejects.toMatchObject({ code: 'incomplete' });
  });

  it('calls a zip whose directory doesn’t hold together damaged, or not a backup, as asked', async () => {
    const zip = writeZip(files);
    const view = new DataView(zip.buffer);
    const directoryAt = view.getUint32(zip.length - 22 + 16, true);
    view.setUint32(directoryAt, 0, true);
    await expect(readZip(blobOf(zip), 'damaged')).rejects.toMatchObject({ code: 'damaged' });
    await expect(readZip(blobOf(zip), 'not-a-backup')).rejects.toMatchObject({ code: 'not-a-backup' });
  });

  it('refuses an entry that runs past the end of the file', async () => {
    const zip = writeZip({ 'a.bin': noise(100) });
    const directoryAt = zip.length - 22 - (46 + 'a.bin'.length);
    const view = new DataView(zip.buffer);
    view.setUint32(directoryAt + 20, 10_000, true);
    view.setUint32(directoryAt + 24, 10_000, true);
    const entry = (await readZip(blobOf(zip), 'damaged')).get('a.bin')!;
    await expect(entry.read()).rejects.toThrow('runs past the end');
  });
});

describe('unzipping no further than a file’s recorded size', () => {
  const MiB = 1024 * 1024;

  it('stops unzipping a file at its recorded size', async () => {
    const zip = blobOf(writeZip({ 'a.bin': new Uint8Array(8 * MiB) }, { deflate: true, recordedSize: MiB }));
    const entry = (await readZip(zip, 'damaged')).get('a.bin')!;
    let handedOver = 0;
    await expect(entry.stream((bytes) => (handedOver += bytes.length))).rejects.toBeInstanceOf(ZipFormatError);
    expect(handedOver).toBeLessThanOrEqual(MiB);
    await expect(entry.read()).rejects.toBeInstanceOf(ZipFormatError);
    expect(await readEntryOrNull(entry)).toBeNull();
  });

  it('hands over unzipped bytes in pieces', async () => {
    const size = 128 * MiB;
    const zip = blobOf(writeZip({ 'a.bin': new Uint8Array(size) }, { deflate: true, zip64Sizes: true }));
    const entry = (await readZip(zip, 'damaged')).get('a.bin')!;
    let total = 0;
    let largest = 0;
    await entry.stream((bytes) => {
      total += bytes.length;
      largest = Math.max(largest, bytes.length);
    });
    expect(total).toBe(size);
    expect(largest).toBeLessThanOrEqual(66 * MiB);
  });

  it('refuses a recorded size its data can’t hold', async () => {
    const zip = blobOf(writeZip({ 'a.bin': new Uint8Array(10) }, { deflate: true, recordedSize: 1024 * MiB }));
    const entry = (await readZip(zip, 'damaged')).get('a.bin')!;
    await expect(entry.read()).rejects.toThrow('records a size its data can’t hold');
    expect(await readEntryOrNull(entry)).toBeNull();
  });

  it('refuses a header entry larger than a header', async () => {
    const zip = writeZip(
      { 'b.yearwego.header.json': noise(100 * 1024), 'b.yearwego.data.encrypted': noise(100) },
      { deflate: true, recordedSize: 100 },
    );
    const opening = locateArchiveParts([{ name: 'b.yearwego.backup.zip', blob: blobOf(zip) }]);
    await expect(opening).rejects.toMatchObject({ code: 'not-a-backup', detail: 'The header is too large.' });
  });
});

describe('checking the files a manifest lists', () => {
  beforeAll(ready);

  function withManifest(paths: string[], data: Uint8Array) {
    const listing = paths.map((path) => ({ path, type: 'recording', size: data.length, checksum: checksum(data) }));
    const unsigned = { entries: listing };
    const manifest = { ...unsigned, manifest_hash: hash32(new TextEncoder().encode(JSON.stringify(unsigned))) };
    return writeZip({ 'manifest.json': new TextEncoder().encode(JSON.stringify(manifest)), 'a.bin': data });
  }

  it('checks a file listed twice once', async () => {
    const data = noise(1000);
    const once = await verifyManifest(await readZip(blobOf(withManifest(['a.bin'], data)), 'damaged'));
    const entries = await readZip(blobOf(withManifest(['a.bin', 'a.bin'], data)), 'damaged');
    const read = vi.spyOn(entries.get('a.bin')!, 'read');
    const twice = await verifyManifest(entries);
    expect(read).toHaveBeenCalledTimes(1);
    expect(twice.integrity).toEqual(once.integrity);
  });
});

describe('writing', () => {
  it('builds a Blob from many pieces, and zeroes them when asked', async () => {
    const pieces = Array.from({ length: 50 }, (_, index) => noise(100_000, index + 1));
    const expected = concat(pieces.map((piece) => piece.slice()));
    const builder = new BlobBuilder(true);
    for (const piece of pieces) builder.push(piece);
    const blob = builder.finish();
    expect(same(new Uint8Array(await blob.arrayBuffer()), expected)).toBe(true);
    expect(pieces.every((piece) => piece.every((byte) => byte === 0))).toBe(true);
  });

  it('writes a zip a file at a time that unzips to the same files', async () => {
    const zip = new ZipBuilder();
    const audio = noise(200_000, 3);
    zip.add('recordings/a.aac', audio, false);
    zip.add('logbook.md', new TextEncoder().encode('# Your YearWeGo Logbook\n'), true);
    const blob = zip.finish();
    expect(blob.type).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(files['recordings/a.aac']).toEqual(audio);
    expect(new TextDecoder().decode(files['logbook.md'])).toBe('# Your YearWeGo Logbook\n');
  });
});

describe('what a failure is called', () => {
  it('says out of memory when the browser runs out, never that the file is damaged', () => {
    expect(asReaderError(new RangeError('Array buffer allocation failed'), 'damaged')).toMatchObject({
      code: 'out-of-memory',
    });
    const inflateFailure = Object.assign(new Error('invalid block type'), { code: 1 });
    expect(asReaderError(inflateFailure, 'damaged')).toMatchObject({ code: 'damaged' });
    const known = new ReaderError('wrong-passphrase');
    expect(asReaderError(known, 'damaged')).toBe(known);
    const bug = new TypeError('Cannot read properties of undefined');
    expect(asReaderError(bug, 'damaged')).toBe(bug);
  });

  /** A Blob whose every read fails with `error`, as a file on a drive that went away does. */
  const refusing = (error: unknown) =>
    ({
      size: 1000,
      slice: () => ({ arrayBuffer: () => Promise.reject(error) }),
    }) as unknown as Blob;

  it('names a read the browser refuses, never damage or not a backup', async () => {
    for (const onFailure of ['damaged', 'not-a-backup'] as const) {
      await expect(readZip(refusing(new DOMException('gone', 'NotReadableError')), onFailure)).rejects.toMatchObject({
        code: 'unreadable-file',
      });
    }
    const refused = new DOMException('gone', 'NotReadableError');
    expect(asReaderError(refused, 'damaged')).toBe(refused);
  });

  it('says out of memory when a read runs out of it', async () => {
    await expect(readZip(refusing(new RangeError('Array buffer allocation failed')), 'damaged')).rejects.toMatchObject({
      code: 'out-of-memory',
    });
  });
});
