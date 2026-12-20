import sodium from 'libsodium-wrappers-sumo';
import { isOutOfMemory, ReaderError } from './errors';

export type KdfParams = {
  keyLength: number;
  opsLimit: number;
  memLimit: number;
  algorithm: number;
};

export const KDF_V1: KdfParams = {
  keyLength: 32,
  opsLimit: 3,
  memLimit: 268_435_456,
  algorithm: 2,
};

export async function ready(): Promise<typeof sodium> {
  await sodium.ready;
  return sodium;
}

export function isSupportedKdf(params: unknown): params is KdfParams {
  if (!params || typeof params !== 'object') return false;
  const value = params as Record<string, unknown>;
  return (
    value.keyLength === KDF_V1.keyLength &&
    value.opsLimit === KDF_V1.opsLimit &&
    value.memLimit === KDF_V1.memLimit &&
    value.algorithm === KDF_V1.algorithm
  );
}

export function deriveKey(passphrase: string, salt: Uint8Array, params: KdfParams): Uint8Array {
  if (salt.length !== sodium.crypto_pwhash_SALTBYTES) {
    throw new ReaderError('damaged', 'The key-stretching salt is the wrong length.');
  }
  try {
    return sodium.crypto_pwhash(
      params.keyLength,
      passphrase,
      salt,
      params.opsLimit,
      params.memLimit,
      params.algorithm,
    );
  } catch (error) {
    // The settings and the salt are checked before this, so a failure here is memory.
    throw new ReaderError('out-of-memory', error instanceof Error ? error.message : String(error));
  }
}

const PACKED_MAGIC = [0x59, 0x57, 0x47, 0x31];
const PACKED_VERSION = 0x01;
export const PACKED_HEADER_BYTES = 5;
export const NONCE_BYTES = 24;
export const TAG_BYTES = 16;

export type PackedParts = { nonce: Uint8Array; ciphertext: Uint8Array };

/** Splits a `YWG1` blob (spec §2.1): the 5-byte header, the 24-byte nonce, then ciphertext ‖ tag.
 *  Every sealed column uses it, and every photo file. */
export function splitPacked(
  blob: Uint8Array,
): { ok: true; parts: PackedParts } | { ok: false; reason: 'too-short' | 'not-ours' | 'newer' } {
  if (blob.length < PACKED_HEADER_BYTES + NONCE_BYTES + TAG_BYTES) return { ok: false, reason: 'too-short' };
  if (PACKED_MAGIC.some((byte, index) => blob[index] !== byte)) return { ok: false, reason: 'not-ours' };
  if (blob[4] !== PACKED_VERSION) return { ok: false, reason: 'newer' };
  return {
    ok: true,
    parts: {
      nonce: blob.subarray(PACKED_HEADER_BYTES, PACKED_HEADER_BYTES + NONCE_BYTES),
      ciphertext: blob.subarray(PACKED_HEADER_BYTES + NONCE_BYTES),
    },
  };
}

export const PADDING_BLOCK_BYTES = 32;

/** The text of a padded value (spec §8.2): libsodium's `sodium_pad` format, to 32-byte blocks.
 *  Null when the padding is malformed. */
export function unpadText(padded: Uint8Array): string | null {
  try {
    return new TextDecoder().decode(sodium.unpad(padded, PADDING_BLOCK_BYTES));
  } catch {
    return null;
  }
}

/** Null when the tag does not verify: wrong key, wrong place, or damaged bytes. Running out of
 *  memory is thrown, so it can't read as a wrong passphrase. */
export function open(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: string,
): Uint8Array | null {
  try {
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, ciphertext, aad, nonce, key);
  } catch (error) {
    if (isOutOfMemory(error)) throw error;
    return null;
  }
}

/** A chunk's nonce (spec §5.2, §9.2): the 16-byte file or stream nonce, then the chunk's index as a
 *  64-bit little-endian number. */
export function chunkNonce(fileNonce: Uint8Array, index: number): Uint8Array {
  const nonce = new Uint8Array(24);
  nonce.set(fileNonce, 0);
  new DataView(nonce.buffer).setBigUint64(16, BigInt(index), true);
  return nonce;
}

export function checksum(bytes: Uint8Array): string {
  return sodium.to_hex(sodium.crypto_generichash(8, bytes, null));
}

export function hash32(bytes: Uint8Array): string {
  return sodium.to_hex(sodium.crypto_generichash(32, bytes, null));
}

export function toHex(bytes: Uint8Array): string {
  return sodium.to_hex(bytes);
}

export function fromBase64UrlNoPadding(text: string): Uint8Array {
  return sodium.from_base64(text, sodium.base64_variants.URLSAFE_NO_PADDING);
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a[index]! ^ b[index]!;
  return diff === 0;
}

export function wipe(bytes: Uint8Array | null | undefined): void {
  bytes?.fill(0);
}

export const aad = {
  archiveChunk: (parts: {
    formatVersion: number;
    saltBase64: string;
    streamNonceHex: string;
    chunkIndex: number;
    isFinal: boolean;
  }) =>
    [
      'v1',
      'backup.archive.chunk',
      String(parts.formatVersion),
      parts.saltBase64,
      parts.streamNonceHex,
      String(parts.chunkIndex),
      parts.isFinal ? 'final' : 'more',
    ].join('|'),
  keyBackup: (cryptoKeyId: string) => `v1|crypto_key_backup|${cryptoKeyId}`,
  dataKey: (cryptoKeyId: string) => `v1|crypto_key.data_encryption_key|${cryptoKeyId}`,
  transcript: (transcriptId: string) => `v1|transcript.text|${transcriptId}`,
  journeyName: (journeyId: string) => `v1|journey.name|${journeyId}`,
  photo: (photoId: string, cryptoKeyId: string) =>
    `v1|photo.image|${photoId}|${cryptoKeyId}`,
  audioChunk: (parts: {
    recordingId: string;
    cryptoKeyId: string;
    fileNonceHex: string;
    sampleRate: number;
    channels: number;
    chunkIndex: number;
    isFinal: boolean;
  }) =>
    [
      'v1',
      'recording.audio.chunk',
      parts.recordingId,
      parts.cryptoKeyId,
      parts.fileNonceHex,
      String(parts.sampleRate),
      String(parts.channels),
      String(parts.chunkIndex),
      parts.isFinal ? 'final' : 'more',
    ].join('|'),
  legacyAudio: (recordingId: string, cryptoKeyId: string) =>
    `v1|recording.audio|${recordingId}|${cryptoKeyId}`,
  measureName: (measureId: string) => `v1|measure.name|${measureId}`,
  measureUnitLabel: (measureId: string) => `v1|measure.unit_label|${measureId}`,
  measureEntryValue: (measureEntryId: string) => `v1|measure_entry.value|${measureEntryId}`,
  measureEntryNote: (measureEntryId: string) => `v1|measure_entry.note|${measureEntryId}`,
  milestoneMeasureTarget: (milestoneMeasureId: string) =>
    `v1|milestone_measure.target_total|${milestoneMeasureId}`,
  milestoneMeasureBaseline: (milestoneMeasureId: string) =>
    `v1|milestone_measure.baseline|${milestoneMeasureId}`,
  milestoneMeasureGoal: (goalId: string) => `v1|milestone_measure_goal.target|${goalId}`,
  routineStepTarget: (stepId: string) => `v1|routine_step.target|${stepId}`,
  routineStepGoalTarget: (goalId: string) => `v1|routine_step_goal.target|${goalId}`,
  routineStepGoalName: (goalId: string) => `v1|routine_step_goal.name|${goalId}`,
};

const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;
const NOT_A_LETTER = /[^a-z]+/g;

/** The app's normalised form (spec §4): words of a–z joined by single dashes. */
export function normalizePassphrase(typed: string): string {
  return typed
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .toLowerCase()
    .replace(NOT_A_LETTER, '-')
    .replace(/^-+|-+$/g, '');
}

