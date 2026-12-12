import sodium from 'libsodium-wrappers-sumo';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseHeader } from '../src/core/archive';
import { decryptChunkedRecording } from '../src/core/audio';
import {
  aad,
  checksum,
  chunkNonce,
  deriveKey,
  hash32,
  open,
  ready,
  splitPacked,
  unpadText,
} from '../src/core/crypto';
import { ReaderError } from '../src/core/errors';
import { SealedStreamOpener } from '../src/core/sealed-stream';
import { vectors } from './helpers';

const v = vectors();
const hex = (bytes: Uint8Array) => sodium.to_hex(bytes);
const bytes = (text: string) => sodium.from_hex(text);

/** A packed `YWG1` blob's nonce and ciphertext, its nonce checked against the vector's own. */
const unpack = (vector: { packed_hex: string; nonce_hex: string }) => {
  const split = splitPacked(bytes(vector.packed_hex));
  if (!split.ok) throw new Error(split.reason);
  expect(hex(split.parts.nonce)).toBe(vector.nonce_hex);
  return split.parts;
};

describe('known-answer vectors from the app (spec/vectors.json)', () => {
  beforeAll(async () => {
    await ready();
  });

  it('reads the header and derives the archive key', () => {
    const header = parseHeader(new TextEncoder().encode(v.archive.header_json));
    expect(header.salt).toBe(v.archive.salt_base64);
    expect(header.kdfParams).toEqual(v.archive.kdf_params);
    const key = deriveKey(v.passphrase, bytes(v.archive.salt_hex), header.kdfParams);
    expect(hex(key)).toBe(v.archive.key_hex);
  });

  it('builds each chunk’s nonce and AAD for the sealed inner zip', () => {
    const streamNonce = bytes(v.archive.stream_nonce_hex);
    expect(v.archive.chunks.map((chunk: { final: boolean }) => chunk.final)).toEqual([false, false, true]);
    for (const chunk of v.archive.chunks) {
      expect(hex(chunkNonce(streamNonce, chunk.index))).toBe(chunk.nonce_hex);
      const chunkAad = aad.archiveChunk({
        formatVersion: v.backup_format_version,
        saltBase64: v.archive.salt_base64,
        streamNonceHex: v.archive.stream_nonce_hex,
        chunkIndex: chunk.index,
        isFinal: chunk.final,
      });
      expect(chunkAad).toBe(chunk.aad);
      const framed = bytes(chunk.framed_hex);
      const plaintext = open(bytes(v.archive.key_hex), bytes(chunk.nonce_hex), framed.subarray(5), chunkAad);
      expect(plaintext && hex(plaintext)).toBe(chunk.plaintext_hex);
    }
  });

  it('opens the sealed inner zip however its bytes arrive', () => {
    const sealed = bytes(v.archive.sealed_hex);
    expect(hex(sealed.subarray(0, 21))).toBe(v.archive.header_hex);
    for (const sliceBytes of [1, 7, sealed.length]) {
      const plaintexts: Uint8Array[] = [];
      const opener = new SealedStreamOpener(
        () => bytes(v.archive.key_hex),
        { formatVersion: v.backup_format_version, saltBase64: v.archive.salt_base64 },
        (plaintext) => plaintexts.push(plaintext),
      );
      for (let at = 0; at < sealed.length; at += sliceBytes) opener.push(sealed.slice(at, at + sliceBytes));
      opener.finish();
      expect(plaintexts.map(hex).join('')).toBe(v.archive.plaintext_hex);
    }
  });

  it('unwraps the root key from the key-backup row with the second key derivation', () => {
    const row = v.key_backup;
    const key = deriveKey(v.passphrase, bytes(row.kdf_salt_hex), JSON.parse(row.kdf_params_json));
    expect(hex(key)).toBe(row.key_hex);
    expect(aad.keyBackup(row.crypto_key_id)).toBe(row.aad);
    const sealed = unpack(row);
    const rootKey = open(key, sealed.nonce, sealed.ciphertext, row.aad);
    expect(rootKey && hex(rootKey)).toBe(row.root_key_hex);
    expect(checksum(rootKey!)).toBe(row.root_key_checksum_hex);
  });

  it('unwraps a data encryption key and checks it', () => {
    const row = v.data_encryption_key;
    expect(aad.dataKey(row.crypto_key_id)).toBe(row.aad);
    const sealed = unpack(row);
    const dek = open(bytes(row.root_key_hex), sealed.nonce, sealed.ciphertext, row.aad);
    expect(dek && hex(dek)).toBe(row.dek_hex);
    expect(checksum(dek!)).toBe(row.checksum_hex);
  });

  it('refuses every stream the spec marks to be refused, whole or in slices', () => {
    const refusals = v.archive_refusals as { name: string; sealed_hex: string }[];
    expect(refusals.map((refusal) => refusal.name)).toEqual([
      'chunks_reordered',
      'final_chunk_missing',
      'data_after_final',
      'final_flag_cleared',
      'unknown_version',
      'ciphertext_flipped',
    ]);
    for (const refusal of refusals) {
      const sealed = bytes(refusal.sealed_hex);
      for (const sliceBytes of [1, 7, sealed.length]) {
        const opener = new SealedStreamOpener(
          () => bytes(v.archive.key_hex),
          { formatVersion: v.backup_format_version, saltBase64: v.archive.salt_base64 },
          () => {},
        );
        const openWhole = () => {
          for (let at = 0; at < sealed.length; at += sliceBytes) opener.push(sealed.slice(at, at + sliceBytes));
          opener.finish();
        };
        expect(openWhole, `${refusal.name} in slices of ${sliceBytes}`).toThrow(ReaderError);
      }
    }
  });

  it('opens every sealed count value, and removes the padding', () => {
    const count = v.count;
    expect(aad.measureName(count.measure_id)).toBe(count.name.aad);
    expect(aad.measureUnitLabel(count.measure_id)).toBe(count.unit_label.aad);
    expect(aad.measureEntryValue(count.measure_entry_id)).toBe(count.value.aad);
    for (const field of ['note', 'long_note', 'empty_note'] as const) {
      expect(aad.measureEntryNote(count.measure_entry_id)).toBe(count[field].aad);
    }
    expect(aad.milestoneMeasureTarget(count.milestone_measure_id)).toBe(count.target_total.aad);
    expect(aad.milestoneMeasureBaseline(count.milestone_measure_id)).toBe(count.baseline.aad);
    // The reader shows no routine steps or past goals, so these open with the AAD the vector carries.
    const routineAndPastGoals = [
      'routine_step_target',
      'routine_step_goal_target',
      'routine_step_goal_name',
      'milestone_measure_goal_target',
    ] as const;
    const fields = [
      'name',
      'unit_label',
      'value',
      'note',
      'long_note',
      'empty_note',
      'target_total',
      'baseline',
      ...routineAndPastGoals,
    ] as const;
    expect([...fields].sort()).toEqual(
      Object.keys(count)
        .filter((field) => typeof count[field] === 'object')
        .sort(),
    );
    expect(bytes(count.long_note.padded_hex).length).toBe(96);
    expect(bytes(count.empty_note.padded_hex).length).toBe(32);
    for (const field of fields) {
      const vector = count[field];
      const sealed = unpack(vector);
      const openCount = (aadText: string) => open(bytes(count.dek_hex), sealed.nonce, sealed.ciphertext, aadText);
      const padded = openCount(vector.aad);
      expect(padded && hex(padded)).toBe(vector.padded_hex);
      expect(unpadText(padded!)).toBe(vector.text);
      // Bound to its row: the same blob under another row's AAD doesn't open.
      expect(openCount(`${vector.aad}x`)).toBeNull();
    }
  });

  it('decrypts a transcript', () => {
    const row = v.transcript;
    expect(aad.transcript(row.transcript_id)).toBe(row.aad);
    const sealed = unpack(row);
    const plaintext = open(bytes(row.dek_hex), sealed.nonce, sealed.ciphertext, row.aad);
    expect(new TextDecoder().decode(plaintext!)).toBe(row.text);
  });

  it('opens a journey’s sealed name and removes its padding', () => {
    const { journey } = v;
    expect(aad.journeyName(journey.journey_id)).toBe(journey.name.aad);
    const split = splitPacked(bytes(journey.name.packed_hex));
    if (!split.ok) throw new Error(split.reason);
    expect(hex(split.parts.nonce)).toBe(journey.name.nonce_hex);
    const padded = open(bytes(journey.dek_hex), split.parts.nonce, split.parts.ciphertext, journey.name.aad)!;
    expect(hex(padded)).toBe(journey.name.padded_hex);
    expect(unpadText(padded)).toBe(journey.name.text);
    expect(unpadText(padded.subarray(0, padded.length - 1))).toBeNull();
  });

  it('opens a cover photo file to its JPEG', () => {
    const photo = v.photo;
    expect(aad.photo(photo.photo_id, photo.crypto_key_id)).toBe(photo.aad);
    const split = splitPacked(bytes(photo.file_hex));
    if (!split.ok) throw new Error(split.reason);
    expect(hex(split.parts.nonce)).toBe(photo.nonce_hex);
    const jpeg = open(bytes(photo.dek_hex), split.parts.nonce, split.parts.ciphertext, photo.aad);
    expect(jpeg && hex(jpeg)).toBe(photo.jpeg_hex);
    expect(open(bytes(photo.dek_hex), split.parts.nonce, split.parts.ciphertext, aad.photo('another', photo.crypto_key_id))).toBeNull();
  });

  it('refuses a value that is not a packed blob, without throwing', () => {
    const packed = bytes(v.transcript.packed_hex);
    expect(splitPacked(packed.subarray(0, 40))).toEqual({ ok: false, reason: 'too-short' });
    expect(splitPacked(packed.subarray(5))).toEqual({ ok: false, reason: 'not-ours' });
    const newer = packed.slice();
    newer[4] = 0x02;
    expect(splitPacked(newer)).toEqual({ ok: false, reason: 'newer' });
  });

  it('builds every audio chunk AAD the same way', () => {
    for (const chunk of v.audio.chunks) {
      expect(
        aad.audioChunk({
          recordingId: v.audio.recording_id,
          cryptoKeyId: v.audio.crypto_key_id,
          fileNonceHex: v.audio.file_nonce_hex,
          sampleRate: v.audio.sample_rate,
          channels: v.audio.channels,
          chunkIndex: chunk.index,
          isFinal: chunk.final,
        }),
      ).toBe(chunk.aad);
    }
  });

  const openAudio = (file: Uint8Array) =>
    decryptChunkedRecording({
      bytes: file,
      key: bytes(v.audio.dek_hex),
      recordingId: v.audio.recording_id,
      cryptoKeyId: v.audio.crypto_key_id,
    });

  it('decrypts the three-chunk recording to its ADTS frames', () => {
    const result = openAudio(bytes(v.audio.file_hex));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(hex(result.audio.bytes)).toBe(v.audio.audio_hex);
    expect(result.audio.complete).toBe(true);
    expect(result.audio.mimeType).toBe('audio/aac');
  });

  it('keeps the audio of a recording with no FINAL chunk, and says it was cut short', () => {
    const withoutFinal = bytes(v.audio.header_hex + v.audio.chunks[0].framed_hex + v.audio.chunks[1].framed_hex);
    const result = openAudio(withoutFinal);
    expect(result.ok && hex(result.audio.bytes)).toBe(v.audio.audio_hex);
    expect(result.ok && result.audio.complete).toBe(false);
  });

  it('keeps the chunks before a partial last chunk', () => {
    const second = v.audio.chunks[1].framed_hex as string;
    const truncated = bytes(v.audio.header_hex + v.audio.chunks[0].framed_hex + second.slice(0, second.length - 20));
    const result = openAudio(truncated);
    expect(result.ok && hex(result.audio.bytes)).toBe(v.audio.chunks[0].frames_hex);
    expect(result.ok && result.audio.complete).toBe(false);
  });

  it('refuses a recording whose first chunk was altered', () => {
    const file = bytes(v.audio.file_hex);
    file[35] = file[35]! ^ 0x01;
    expect(openAudio(file)).toEqual({ ok: false, reason: 'damaged' });
  });

  it('matches the entry checksum and manifest hash', () => {
    expect(checksum(bytes(v.checksums.entry_checksum.input_hex))).toBe(
      v.checksums.entry_checksum.blake2b_8_hex,
    );
    expect(hash32(new TextEncoder().encode(v.checksums.manifest_hash.manifest_without_hash_json))).toBe(
      v.checksums.manifest_hash.blake2b_32_hex,
    );
  });
});
