import { Inflate, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { isOutOfMemory, ReaderError } from './errors';

/** One file in a zip held in a Blob: a chosen file, or the opened inner zip. Its bytes are read
 *  only when asked, so the reader never holds a whole archive in memory. */
export type ZipEntry = {
  path: string;
  /** Uncompressed size, from the zip's directory. */
  size: number;
  /** Size in the zip, from its directory. */
  compressedSize: number;
  read: () => Promise<Uint8Array>;
  /** The uncompressed bytes in order, a slice at a time. */
  stream: (onData: (bytes: Uint8Array) => void) => Promise<void>;
};

export type ZipEntries = Map<string, ZipEntry>;

/** The zip's own structure doesn't hold together. */
export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

/** The zip stops before its end: a copy or download that didn't finish. */
export class ZipIncompleteError extends ZipFormatError {
  constructor(message: string) {
    super(message);
    this.name = 'ZipIncompleteError';
  }
}

/** fflate marks its own errors with a numeric `code`. A DOMException has one too, and is the
 *  browser's, not the zip's. */
function isFlateError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) return false;
  return error instanceof Error && typeof (error as { code?: unknown }).code === 'number';
}

export function isZipFailure(error: unknown): error is Error {
  return error instanceof ZipFormatError || isFlateError(error);
}

/** Out of memory is checked first: an allocation failure once read as a damaged file. Only a
 *  zip or inflate failure is the file's fault; anything else passes through as it is. */
export function asReaderError(error: unknown, onZipFailure: 'not-a-backup' | 'damaged'): unknown {
  if (error instanceof ReaderError) return error;
  if (isOutOfMemory(error)) return new ReaderError('out-of-memory');
  if (error instanceof ZipIncompleteError && onZipFailure === 'not-a-backup') {
    return new ReaderError('incomplete', error.message);
  }
  if (isZipFailure(error)) return new ReaderError(onZipFailure, error.message);
  return error;
}

const SLICE_BYTES = 4 * 1024 * 1024;
const INFLATE_PIECE_BYTES = 64 * 1024;
/** Deflate can't expand a byte past about 1,032 times. */
const MAX_DEFLATE_RATIO = 1032;
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const ZIP64_LOCATOR_BYTES = 20;
const ZIP64_END_BYTES = 56;
const ZIP64_EXTRA_ID = 0x0001;
/** Room for the local header's extra field, so most entries read in one slice. */
const LOCAL_EXTRA_ALLOWANCE = 1024;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const STORED = 0;
const DEFLATED = 8;

const SIGNATURE = {
  local: 0x04034b50,
  central: 0x02014b50,
  end: 0x06054b50,
  zip64Locator: 0x07064b50,
  zip64End: 0x06064b50,
} as const;

/** Every read of a chosen file or the opened inner zip goes through here. */
export async function slice(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  try {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  } catch (error) {
    throw new ReaderError(isOutOfMemory(error) ? 'out-of-memory' : 'unreadable-file', String(error));
  }
}

/** The whole Blob, a slice at a time. */
export async function streamBlob(blob: Blob, onData: (bytes: Uint8Array) => void): Promise<void> {
  for (let at = 0; at < blob.size; at += SLICE_BYTES) {
    onData(await slice(blob, at, Math.min(blob.size, at + SLICE_BYTES)));
  }
}

/** Little-endian fields that throw `ZipFormatError`, not a RangeError, past the end. */
class Fields {
  private readonly view: DataView;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private check(offset: number, length: number): void {
    if (offset < 0 || offset + length > this.bytes.length) {
      throw new ZipFormatError('A zip record runs past its end.');
    }
  }

  u16(offset: number): number {
    this.check(offset, 2);
    return this.view.getUint16(offset, true);
  }

  u32(offset: number): number {
    this.check(offset, 4);
    return this.view.getUint32(offset, true);
  }

  u64(offset: number): number {
    this.check(offset, 8);
    const value = this.view.getBigUint64(offset, true);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipFormatError('A zip size is too large.');
    return Number(value);
  }

  sub(offset: number, length: number): Uint8Array {
    this.check(offset, length);
    return this.bytes.subarray(offset, offset + length);
  }
}

type Located = {
  path: string;
  method: number;
  encrypted: boolean;
  compressedSize: number;
  size: number;
  nameLength: number;
  localOffset: number;
};

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (utf8) return new TextDecoder().decode(bytes);
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

function findEnd(tail: Uint8Array): number {
  for (let at = tail.length - END_BYTES; at >= 0; at -= 1) {
    if (tail[at] === 0x50 && tail[at + 1] === 0x4b && tail[at + 2] === 0x05 && tail[at + 3] === 0x06) {
      return at;
    }
  }
  throw new ZipIncompleteError('This isn’t a complete zip file.');
}

async function zip64End(blob: Blob, endOffset: number) {
  if (endOffset < ZIP64_LOCATOR_BYTES) throw new ZipFormatError('The zip’s 64-bit directory is missing.');
  const locator = new Fields(await slice(blob, endOffset - ZIP64_LOCATOR_BYTES, endOffset));
  if (locator.u32(0) !== SIGNATURE.zip64Locator) {
    throw new ZipFormatError('The zip’s 64-bit directory is missing.');
  }
  const recordOffset = locator.u64(8);
  const record = new Fields(await slice(blob, recordOffset, recordOffset + ZIP64_END_BYTES));
  if (record.u32(0) !== SIGNATURE.zip64End) throw new ZipFormatError('The zip’s 64-bit directory is damaged.');
  return { count: record.u64(32), directorySize: record.u64(40), directoryOffset: record.u64(48) };
}

function zip64Extra(extra: Fields): Fields {
  for (let at = 0; at + 4 <= extra.bytes.length; ) {
    const id = extra.u16(at);
    const length = extra.u16(at + 2);
    if (id === ZIP64_EXTRA_ID) return new Fields(extra.sub(at + 4, length));
    at += 4 + length;
  }
  throw new ZipFormatError('A zip entry’s 64-bit sizes are missing.');
}

async function centralDirectory(blob: Blob): Promise<Located[]> {
  const tailStart = Math.max(0, blob.size - END_BYTES - MAX_COMMENT_BYTES);
  const tail = new Fields(await slice(blob, tailStart, blob.size));
  const endAt = findEnd(tail.bytes);
  let count = tail.u16(endAt + 10);
  let directorySize = tail.u32(endAt + 12);
  let directoryOffset = tail.u32(endAt + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    ({ count, directorySize, directoryOffset } = await zip64End(blob, tailStart + endAt));
  }
  if (directoryOffset + directorySize > blob.size) {
    throw new ZipFormatError('The zip’s directory runs past the end of the file.');
  }

  const directory = new Fields(await slice(blob, directoryOffset, directoryOffset + directorySize));
  const located: Located[] = [];
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    if (directory.u32(at) !== SIGNATURE.central) throw new ZipFormatError('The zip’s directory is damaged.');
    const flags = directory.u16(at + 8);
    const nameLength = directory.u16(at + 28);
    const extraLength = directory.u16(at + 30);
    const commentLength = directory.u16(at + 32);
    let compressedSize = directory.u32(at + 20);
    let size = directory.u32(at + 24);
    let localOffset = directory.u32(at + 42);
    if (size === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      const wide = zip64Extra(new Fields(directory.sub(at + CENTRAL_HEADER_BYTES + nameLength, extraLength)));
      let field = 0;
      if (size === 0xffffffff) {
        size = wide.u64(field);
        field += 8;
      }
      if (compressedSize === 0xffffffff) {
        compressedSize = wide.u64(field);
        field += 8;
      }
      if (localOffset === 0xffffffff) localOffset = wide.u64(field);
    }
    located.push({
      path: decodeName(directory.sub(at + CENTRAL_HEADER_BYTES, nameLength), (flags & FLAG_UTF8) !== 0),
      method: directory.u16(at + 10),
      encrypted: (flags & FLAG_ENCRYPTED) !== 0,
      compressedSize,
      size,
      nameLength,
      localOffset,
    });
    at += CENTRAL_HEADER_BYTES + nameLength + extraLength + commentLength;
  }
  return located;
}

/** A piece at a time, so one push never unzips more than about 66 MB. */
function pushInPieces(inflater: Inflate, bytes: Uint8Array, final: boolean): void {
  let at = 0;
  do {
    const next = Math.min(bytes.length, at + INFLATE_PIECE_BYTES);
    inflater.push(bytes.subarray(at, next), final && next === bytes.length);
    at = next;
  } while (at < bytes.length);
}

function entryFor(blob: Blob, located: Located): ZipEntry {
  const { path, localOffset, compressedSize } = located;

  const tooLarge = () => new ZipFormatError(`${path} holds more than its recorded size.`);

  const checkReadable = () => {
    if (located.encrypted) throw new ZipFormatError(`${path} has a zip password.`);
    if (located.method !== STORED && located.method !== DEFLATED) {
      throw new ZipFormatError(`${path} uses compression method ${located.method}.`);
    }
  };

  const dataOffset = (header: Fields): number => {
    if (header.u32(0) !== SIGNATURE.local) throw new ZipFormatError(`${path} has no local header.`);
    return LOCAL_HEADER_BYTES + header.u16(26) + header.u16(28);
  };

  const read = async (): Promise<Uint8Array> => {
    checkReadable();
    const guess = LOCAL_HEADER_BYTES + located.nameLength + LOCAL_EXTRA_ALLOWANCE + compressedSize;
    const window = new Fields(await slice(blob, localOffset, localOffset + guess));
    const start = dataOffset(window);
    const compressed =
      start + compressedSize <= window.bytes.length
        ? window.sub(start, compressedSize)
        : await slice(blob, localOffset + start, localOffset + start + compressedSize);
    if (compressed.length !== compressedSize) throw new ZipFormatError(`${path} runs past the end of the file.`);
    if (located.method === STORED) return compressed;
    if (located.size > compressedSize * MAX_DEFLATE_RATIO + 1024) {
      throw new ZipFormatError(`${path} records a size its data can’t hold.`);
    }
    const out = new Uint8Array(located.size);
    let written = 0;
    const inflater = new Inflate((data) => {
      if (written + data.length > out.length) throw tooLarge();
      out.set(data, written);
      written += data.length;
    });
    pushInPieces(inflater, compressed, true);
    return out.subarray(0, written);
  };

  const stream = async (onData: (bytes: Uint8Array) => void): Promise<void> => {
    checkReadable();
    const start = localOffset + dataOffset(new Fields(await slice(blob, localOffset, localOffset + LOCAL_HEADER_BYTES)));
    const end = start + compressedSize;
    if (end > blob.size) throw new ZipFormatError(`${path} runs past the end of the file.`);
    if (located.method === STORED) {
      await streamBlob(blob.slice(start, end), onData);
      return;
    }
    let written = 0;
    const inflater = new Inflate((data) => {
      written += data.length;
      if (written > located.size) throw tooLarge();
      onData(data);
    });
    for (let at = start; at < end; at += SLICE_BYTES) {
      const next = Math.min(end, at + SLICE_BYTES);
      pushInPieces(inflater, await slice(blob, at, next), next === end);
    }
  };

  return { path, size: located.size, compressedSize, read, stream };
}

export async function isZip(blob: Blob): Promise<boolean> {
  const head = await slice(blob, 0, 2);
  return head.length === 2 && head[0] === 0x50 && head[1] === 0x4b;
}

export async function readZip(blob: Blob, onFailure: 'not-a-backup' | 'damaged'): Promise<ZipEntries> {
  let located: Located[];
  try {
    located = await centralDirectory(blob);
  } catch (error) {
    throw asReaderError(error, onFailure);
  }
  const entries: ZipEntries = new Map();
  for (const item of located) {
    if (item.path.endsWith('/') || item.path.startsWith('__MACOSX/')) continue;
    entries.set(item.path, entryFor(blob, item));
  }
  return entries;
}

/** Null when the entry's own bytes don't hold together; the rest of the archive still reads. */
export async function readEntryOrNull(entry: ZipEntry): Promise<Uint8Array | null> {
  try {
    return await entry.read();
  } catch (error) {
    if (isZipFailure(error)) return null;
    throw asReaderError(error, 'damaged');
  }
}

export function findBySuffix(entries: ZipEntries, suffix: string): ZipEntry | null {
  for (const [name, entry] of entries) {
    if (name.endsWith(suffix)) return entry;
  }
  return null;
}

const BATCH_BYTES = 4 * 1024 * 1024;

/** Gathers bytes into a Blob a few megabytes at a time, so they leave the page's memory as they
 *  arrive. With `wipe`, each batch is zeroed once the Blob holds its copy. */
export class BlobBuilder {
  private readonly parts: Blob[] = [];
  private batch: Uint8Array[] = [];
  private batchBytes = 0;

  constructor(private readonly wipe = false) {}

  push(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.batch.push(bytes);
    this.batchBytes += bytes.length;
    if (this.batchBytes >= BATCH_BYTES) this.flush();
  }

  finish(type = ''): Blob {
    this.flush();
    return new Blob(this.parts, { type });
  }

  private flush(): void {
    if (this.batch.length === 0) return;
    this.parts.push(new Blob(this.batch as BlobPart[]));
    if (this.wipe) for (const bytes of this.batch) bytes.fill(0);
    this.batch = [];
    this.batchBytes = 0;
  }
}

/** A zip written as it goes. Already-compressed files (audio, photos) are stored, not deflated. */
export class ZipBuilder {
  private readonly out = new BlobBuilder();
  private readonly failures: Error[] = [];
  private readonly zip = new Zip((error, chunk) => {
    if (error) this.failures.push(error);
    else this.out.push(chunk);
  });

  add(path: string, data: Uint8Array, compress: boolean): void {
    const file = compress ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path);
    this.zip.add(file);
    file.push(data, true);
  }

  finish(): Blob {
    this.zip.end();
    if (this.failures[0]) throw this.failures[0];
    return this.out.finish('application/zip');
  }
}
