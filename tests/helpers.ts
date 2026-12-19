import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import sodium from 'libsodium-wrappers-sumo';
import initSqlJs from 'sql.js';
import type { ArchiveFile, OpenedBackup, SqlLoader, UnsealedArchive } from '../src/core';
import { aad, chunkNonce, deriveKey, fromBase64UrlNoPadding } from '../src/core/crypto';
import { SealedStreamOpener } from '../src/core/sealed-stream';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const loadSql: SqlLoader = () =>
  initSqlJs({
    wasmBinary: new Uint8Array(readFileSync(path.join(root, 'node_modules/sql.js/dist/sql-wasm.wasm')))
      .buffer as ArrayBuffer,
  });

export function fixtureBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(root, 'fixtures', name)));
}

export function asFile(name: string, bytes: Uint8Array): ArchiveFile {
  return { name, blob: new Blob([bytes as BlobPart]) };
}

export function fixture(name: string): ArchiveFile {
  return asFile(name, fixtureBytes(name));
}

export function vectors() {
  return JSON.parse(readFileSync(path.join(root, 'spec/vectors.json'), 'utf8'));
}

export const GOLDEN = 'golden.yearwego.backup.zip';
export const GOLDEN_COUNTS = 'golden-counts.yearwego.backup.zip';
/** From 2026-12-03: a journey's photo and a milestone's own (spec §8.3). */
export const GOLDEN_PHOTOS = 'golden-photos.yearwego.backup.zip';
/** From 2026-12-04: the photos archive, zipped as the Android app zips it (spec §5). */
export const GOLDEN_ANDROID = 'golden-android.yearwego.backup.zip';
/** From 2026-12-19: a daily routine with past goals and names, counts on several milestones and on
 *  none, and what each milestone aims for (spec §10.3, §10.6, §10.7). */
export const GOLDEN_ROUTINE = 'golden-routine.yearwego.backup.zip';

const PASSPHRASE = 'test';

/** Every file in the opened inner zip, read whole: fine for the small golden archives. */
export async function innerFiles(archive: UnsealedArchive): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};
  for (const [name, entry] of archive.entries) files[name] = await entry.read();
  return files;
}

export function archiveKey(archive: UnsealedArchive, passphrase = PASSPHRASE): Uint8Array {
  return deriveKey(passphrase, fromBase64UrlNoPadding(archive.header.salt), archive.header.kdfParams);
}

/** The backup `name`'s inner zip, unsealed whole, for a test of its layout: the reader skips the
 *  entries that tell the zips apart. */
export function innerZipOf(name: string, archive: UnsealedArchive): Uint8Array {
  const outer = unzipSync(fixtureBytes(name));
  const sealed = Object.entries(outer).find(([entry]) => entry.endsWith('.yearwego.data.encrypted'))![1];
  const parts: Uint8Array[] = [];
  const opener = new SealedStreamOpener(
    () => archiveKey(archive),
    { formatVersion: archive.header.backupFormatVersion, saltBase64: archive.header.salt },
    (bytes) => parts.push(bytes.slice()),
  );
  opener.push(sealed);
  opener.finish();
  return concat(parts);
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Seals an inner zip as the app does (spec §5.2): a `YWGB` header, then chunks of `chunkBytes`
 *  with the last one FINAL. The app seals 1 MiB a chunk. */
export function sealStream(
  innerZip: Uint8Array,
  key: Uint8Array,
  saltBase64: string,
  chunkBytes = 1024 * 1024,
): Uint8Array {
  const streamNonce = sodium.randombytes_buf(16);
  const parts: Uint8Array[] = [Uint8Array.from([0x59, 0x57, 0x47, 0x42, 0x01]), streamNonce];
  let chunkIndex = 0;
  let offset = 0;
  do {
    const plaintext = innerZip.subarray(offset, offset + chunkBytes);
    offset += plaintext.length;
    const isFinal = offset >= innerZip.length;
    const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      plaintext,
      aad.archiveChunk({
        formatVersion: 1,
        saltBase64,
        streamNonceHex: sodium.to_hex(streamNonce),
        chunkIndex,
        isFinal,
      }),
      null,
      chunkNonce(streamNonce, chunkIndex),
      key,
    );
    const framing = new Uint8Array(5);
    new DataView(framing.buffer).setUint32(0, ciphertext.length, true);
    framing[4] = isFinal ? 1 : 0;
    parts.push(framing, ciphertext);
    chunkIndex += 1;
  } while (offset < innerZip.length);
  return concat(parts);
}

/** The backup `name` with its sealed entry swapped for `sealed`; `level` 0 stores it. */
export function withSealed(name: string, sealed: Uint8Array, level: 0 | 6 = 6): ArchiveFile {
  const outer = unzipSync(fixtureBytes(name));
  const tree: Zippable = {};
  for (const [entry, bytes] of Object.entries(outer)) {
    tree[entry] = entry.endsWith('.yearwego.data.encrypted') ? [sealed, { level }] : bytes;
  }
  return asFile(name, zipSync(tree));
}

/** Rebuilds the backup `name` with changed inner files, sealed the way the app seals it. */
export async function resealWith(
  name: string,
  archive: UnsealedArchive,
  change: (inner: Record<string, Uint8Array>) => void,
): Promise<ArchiveFile> {
  const inner = await innerFiles(archive);
  change(inner);
  return withSealed(name, sealStream(zipSync(inner), archiveKey(archive), archive.header.salt));
}

/** Rebuilds the backup `name` with its database changed by `change`'s SQL. */
export async function withDatabase(
  name: string,
  archive: UnsealedArchive,
  change: (run: (sql: string) => void) => void,
): Promise<ArchiveFile> {
  const SQL = await loadSql();
  return resealWith(name, archive, (inner) => {
    const dbPath = Object.keys(inner).find((path) => path.endsWith('.yearwego.backup.db'))!;
    const db = new SQL.Database(inner[dbPath]);
    change((sql) => db.run(sql));
    inner[dbPath] = db.export();
    db.close();
  });
}

export async function exported(backup: OpenedBackup): Promise<Record<string, Uint8Array>> {
  return unzipSync(new Uint8Array(await (await backup.exportAll()).arrayBuffer()));
}
