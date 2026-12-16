import { aad, chunkNonce, open, toHex } from './crypto';
import { ReaderError } from './errors';

const STREAM_MAGIC = [0x59, 0x57, 0x47, 0x42]; // YWGB
const ONE_PIECE_MAGIC = [0x59, 0x57, 0x47, 0x31]; // YWG1
const STREAM_VERSION = 0x01;
const MAGIC_BYTES = 4;
const HEADER_BYTES = 21;
const STREAM_NONCE_BYTES = 16;
const FRAMING_BYTES = 5;
const TAG_BYTES = 16;
const FLAG_FINAL = 0x01;
/** The largest chunk a reader accepts (spec §5.2), so a damaged length can't ask for gigabytes. */
const MAX_CHUNK_BYTES = 16 * 1024 * 1024 + TAG_BYTES;

export type SealedStreamContext = { formatVersion: number; saltBase64: string };

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  return magic.every((byte, index) => bytes[index] === byte);
}

/** Bytes waiting to be framed, kept as the arrays they arrived in. */
class ByteQueue {
  private parts: Uint8Array[] = [];
  length = 0;

  push(bytes: Uint8Array): void {
    this.parts.push(bytes);
    this.length += bytes.length;
  }

  peek(count: number): Uint8Array {
    const out = new Uint8Array(count);
    let filled = 0;
    for (const part of this.parts) {
      if (filled === count) break;
      const take = Math.min(count - filled, part.length);
      out.set(part.subarray(0, take), filled);
      filled += take;
    }
    return out;
  }

  take(count: number): Uint8Array {
    const first = this.parts[0];
    if (first && first.length >= count) {
      const taken = first.subarray(0, count);
      this.consume(count);
      return taken;
    }
    const out = this.peek(count);
    this.consume(count);
    return out;
  }

  private consume(count: number): void {
    this.length -= count;
    let left = count;
    while (left > 0) {
      const first = this.parts[0]!;
      if (first.length <= left) {
        left -= first.length;
        this.parts.shift();
      } else {
        this.parts[0] = first.subarray(left);
        left = 0;
      }
    }
  }
}

function afterFinal(): ReaderError {
  return new ReaderError('damaged', 'Data follows the final chunk of this backup.');
}

/** Opens the sealed inner zip (spec §5.2) as its bytes arrive: a `YWGB` header, then chunks sealed
 *  one by one, the last marked FINAL. Each chunk's plaintext goes to `onPlaintext` in order.
 *  `keyFor` runs when the first chunk arrives, so a stream this reader can't open is refused before
 *  the passphrase is stretched. */
export class SealedStreamOpener {
  private readonly queue = new ByteQueue();
  private key: Uint8Array | null = null;
  private streamNonce: Uint8Array | null = null;
  private chunkIndex = 0;
  private finished = false;

  constructor(
    private readonly keyFor: () => Uint8Array,
    private readonly context: SealedStreamContext,
    private readonly onPlaintext: (bytes: Uint8Array) => void,
  ) {}

  push(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    if (this.finished) throw afterFinal();
    this.queue.push(bytes);
    if (!this.streamNonce && !this.readHeader()) return;
    while (this.queue.length >= FRAMING_BYTES) {
      const framing = this.queue.peek(FRAMING_BYTES);
      const length = new DataView(framing.buffer).getUint32(0, true);
      if (length < TAG_BYTES || length > MAX_CHUNK_BYTES) {
        throw new ReaderError('damaged', `Chunk ${this.chunkIndex} has a damaged length.`);
      }
      if (this.queue.length < FRAMING_BYTES + length) return;
      const isFinal = (framing[4]! & FLAG_FINAL) !== 0;
      this.queue.take(FRAMING_BYTES);
      this.openChunk(this.queue.take(length), isFinal);
      if (isFinal) {
        this.finished = true;
        if (this.queue.length > 0) throw afterFinal();
        return;
      }
    }
  }

  /** Call once the last byte has arrived. */
  finish(): void {
    if (!this.streamNonce) throw new ReaderError('incomplete', 'The encrypted data is too short.');
    if (!this.finished) throw new ReaderError('incomplete', 'This backup ends before its final chunk.');
  }

  /** False until the whole header has arrived. */
  private readHeader(): boolean {
    if (this.queue.length >= MAGIC_BYTES) {
      const magic = this.queue.peek(MAGIC_BYTES);
      if (startsWith(magic, ONE_PIECE_MAGIC)) {
        throw new ReaderError(
          'older-backup',
          'Sealed in one piece, as the app did up to 1.0.0 (20). This reader opens only backups sealed in chunks.',
        );
      }
      if (!startsWith(magic, STREAM_MAGIC)) {
        throw new ReaderError('not-a-backup', 'The encrypted data is not a YearWeGo stream.');
      }
    }
    if (this.queue.length < HEADER_BYTES) return false;
    const header = this.queue.take(HEADER_BYTES);
    if (header[4] !== STREAM_VERSION) {
      throw new ReaderError('unsupported-version', `Stream version ${header[4]}.`);
    }
    this.streamNonce = header.slice(5, 5 + STREAM_NONCE_BYTES);
    return true;
  }

  private openChunk(ciphertext: Uint8Array, isFinal: boolean): void {
    const streamNonce = this.streamNonce!;
    this.key ??= this.keyFor();
    const plaintext = open(
      this.key,
      chunkNonce(streamNonce, this.chunkIndex),
      ciphertext,
      aad.archiveChunk({
        formatVersion: this.context.formatVersion,
        saltBase64: this.context.saltBase64,
        streamNonceHex: toHex(streamNonce),
        chunkIndex: this.chunkIndex,
        isFinal,
      }),
    );
    if (!plaintext) {
      if (this.chunkIndex === 0) throw new ReaderError('wrong-passphrase');
      throw new ReaderError('damaged', `Chunk ${this.chunkIndex} doesn’t match its seal.`);
    }
    this.chunkIndex += 1;
    this.onPlaintext(plaintext);
  }
}
