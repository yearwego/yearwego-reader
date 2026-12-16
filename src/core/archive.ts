import {
  deriveKey,
  fromBase64UrlNoPadding,
  isSupportedKdf,
  normalizePassphrase,
  ready,
  wipe,
  type KdfParams,
} from './crypto';
import { ReaderError } from './errors';
import { verifyManifest, type IntegrityReport, type Manifest } from './manifest';
import { SealedStreamOpener } from './sealed-stream';
import {
  asReaderError,
  BlobBuilder,
  findBySuffix,
  isZip,
  readZip,
  slice,
  streamBlob,
  type ZipEntries,
  type ZipEntry,
} from './zip';

export const BACKUP_FORMAT_VERSION = 1;

const HEADER_SUFFIX = '.yearwego.header.json';
const SEALED_SUFFIX = '.yearwego.data.encrypted';
/** The header is a few hundred bytes; anything far larger isn't one. */
const MAX_HEADER_BYTES = 64 * 1024;

/** A chosen file. A `File` is a `Blob`, read a slice at a time, never whole. */
export type ArchiveFile = { name: string; blob: Blob };

/** The sealed inner zip: a zip entry, or a loose file. */
type SealedSource = { stream: (onData: (bytes: Uint8Array) => void) => Promise<void> };

export type BackupHeader = {
  salt: string;
  backupFormatVersion: number;
  kdfParams: KdfParams;
};

export type ProgressStep =
  | 'reading'
  | 'unlocking-backup'
  | 'checking'
  | 'opening-database'
  | 'unlocking-words'
  | 'reading-words'
  | 'done';

/** May return a promise; the reader waits for it, so a page can repaint before slow steps. */
export type ProgressCallback = (step: ProgressStep) => void | Promise<void>;

export type UnsealedArchive = {
  header: BackupHeader;
  manifest: Manifest | null;
  entries: ZipEntries;
  integrity: IntegrityReport;
  /** The passphrase text that opened the archive (after the relaxed retry, if one was needed).
   *  `unlockBackup` clears it once used. */
  passphrase: string;
};

async function readHeaderEntry(entry: ZipEntry): Promise<Uint8Array> {
  if (entry.size > MAX_HEADER_BYTES || entry.compressedSize > MAX_HEADER_BYTES) {
    throw new ReaderError('not-a-backup', 'The header is too large.');
  }
  try {
    return await entry.read();
  } catch (error) {
    throw asReaderError(error, 'not-a-backup');
  }
}

async function readHeaderFile(blob: Blob): Promise<Uint8Array> {
  if (blob.size > MAX_HEADER_BYTES) throw new ReaderError('not-a-backup', 'The header is too large.');
  return slice(blob, 0, blob.size);
}

/** One zip, or its two files after something unzipped it. */
export async function locateArchiveParts(files: ArchiveFile[]): Promise<{
  header: BackupHeader;
  sealed: SealedSource;
}> {
  let headerBytes: Uint8Array | null = null;
  let sealed: SealedSource | null = null;
  let looseParts = 0;

  for (const file of files) {
    if (await isZip(file.blob)) {
      const entries = await readZip(file.blob, 'not-a-backup');
      const headerEntry = findBySuffix(entries, HEADER_SUFFIX);
      if (!headerBytes && headerEntry) headerBytes = await readHeaderEntry(headerEntry);
      sealed ??= findBySuffix(entries, SEALED_SUFFIX);
    } else if (file.name.endsWith(HEADER_SUFFIX) || file.name.endsWith('.json')) {
      if (headerBytes) continue;
      headerBytes = await readHeaderFile(file.blob);
      if (file.name.endsWith(HEADER_SUFFIX)) looseParts += 1;
    } else if (file.name.endsWith(SEALED_SUFFIX) || file.name.endsWith('.encrypted')) {
      if (sealed) continue;
      const blob = file.blob;
      sealed = { stream: (onData) => streamBlob(blob, onData) };
      if (file.name.endsWith(SEALED_SUFFIX)) looseParts += 1;
    }
  }

  if (!headerBytes || !sealed) {
    throw new ReaderError(looseParts === 1 ? 'needs-both-files' : 'not-a-backup');
  }
  return { header: parseHeader(headerBytes), sealed };
}

export function parseHeader(bytes: Uint8Array): BackupHeader {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ReaderError('not-a-backup', 'The header is not JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.salt !== 'string') {
    throw new ReaderError('not-a-backup', 'The header has no salt.');
  }
  const version = typeof parsed.backupFormatVersion === 'number' ? parsed.backupFormatVersion : 0;
  if (version !== BACKUP_FORMAT_VERSION) {
    throw new ReaderError('unsupported-version', `Backup format ${version}.`);
  }
  if (!isSupportedKdf(parsed.kdfParams)) {
    throw new ReaderError('unsupported-version', 'Unexpected key-stretching settings.');
  }
  return { salt: parsed.salt, backupFormatVersion: version, kdfParams: parsed.kdfParams };
}

/** The inner zip, opened chunk by chunk into a Blob (spec §5.2). */
async function openSealed(
  sealed: SealedSource,
  keyFor: () => Uint8Array,
  header: BackupHeader,
): Promise<Blob> {
  const inner = new BlobBuilder(true);
  const opener = new SealedStreamOpener(
    keyFor,
    { formatVersion: header.backupFormatVersion, saltBase64: header.salt },
    (bytes) => inner.push(bytes),
  );
  await sealed.stream((bytes) => opener.push(bytes));
  opener.finish();
  return inner.finish('application/zip');
}

export async function unsealArchive(
  files: ArchiveFile[],
  passphrase: string,
  onProgress: ProgressCallback = () => {},
): Promise<UnsealedArchive> {
  await ready();
  await onProgress('reading');
  const { header, sealed } = await locateArchiveParts(files);

  let salt: Uint8Array;
  try {
    salt = fromBase64UrlNoPadding(header.salt);
  } catch {
    throw new ReaderError('not-a-backup', 'The header salt is not readable.');
  }

  await onProgress('unlocking-backup');
  const usedPassphrase = normalizePassphrase(passphrase);
  let inner: Blob;
  const derived: Uint8Array[] = [];
  try {
    inner = await openSealed(
      sealed,
      () => {
        const key = deriveKey(usedPassphrase, salt, header.kdfParams);
        derived.push(key);
        return key;
      },
      header,
    );
  } catch (error) {
    throw asReaderError(error, 'damaged');
  } finally {
    for (const key of derived) wipe(key);
  }

  await onProgress('checking');
  const entries = await readZip(inner, 'damaged');
  const { manifest, integrity } = await verifyManifest(entries);
  return { header, manifest, entries, integrity, passphrase: usedPassphrase };
}
