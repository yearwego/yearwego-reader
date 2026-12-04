import {
  aad,
  checksum,
  deriveKey,
  isSupportedKdf,
  normalizePassphrase,
  open,
  splitPacked,
  toHex,
  wipe,
  type PackedParts,
} from './crypto';
import { asBytes, asString, type BackupDatabase } from './database';
import { isOutOfMemory, ReaderError } from './errors';

type KeyBackupRow = {
  cryptoKeyId: string;
  sealedRootKey: PackedParts;
  kdfSalt: Uint8Array;
  kdfParamsJson: string;
};

function activeRootKeyId(db: BackupDatabase): string | null {
  const [row] = db.all(
    `SELECT id FROM crypto_keys WHERE type = 'key_encryption_key'
     ORDER BY version DESC, created_at DESC LIMIT 1`,
  );
  return asString(row?.id);
}

/** The manifest’s row, else the active root key’s: the same row in every backup the app makes
 *  (spec §7.1). */
function keyBackupRow(db: BackupDatabase, manifestRowId: string | null): KeyBackupRow | null {
  const rows = db.all('SELECT id, crypto_key_id, encrypted_key, kdf_salt, kdf_params_json FROM crypto_key_backups');
  const activeId = activeRootKeyId(db);
  const row =
    rows.find((candidate) => manifestRowId !== null && asString(candidate.id) === manifestRowId) ??
    rows.find((candidate) => activeId !== null && asString(candidate.crypto_key_id) === activeId);
  if (!row) return null;
  const cryptoKeyId = asString(row.crypto_key_id);
  const encryptedKey = asBytes(row.encrypted_key);
  const split = encryptedKey ? splitPacked(encryptedKey) : null;
  const kdfSalt = asBytes(row.kdf_salt);
  const kdfParamsJson = asString(row.kdf_params_json);
  if (!cryptoKeyId || !split?.ok || !kdfSalt || !kdfParamsJson) return null;
  return { cryptoKeyId, sealedRootKey: split.parts, kdfSalt, kdfParamsJson };
}

function kdfParamsOf(row: KeyBackupRow) {
  let params: unknown;
  try {
    params = JSON.parse(row.kdfParamsJson);
  } catch {
    return null;
  }
  return isSupportedKdf(params) ? params : null;
}

/** The second Argon2id run: the passphrase against the key row’s own salt. The row opens with the
 *  passphrase that opened the archive (spec §7.1), so a row that won’t is damage. */
export function unlockRootKey(
  db: BackupDatabase,
  passphrase: string,
  manifestRowId: string | null,
): Uint8Array {
  const row = keyBackupRow(db, manifestRowId);
  if (!row) throw new ReaderError('damaged', 'The backup has no readable key row.');
  const params = kdfParamsOf(row);
  if (!params) throw new ReaderError('damaged', 'The key row’s key-stretching settings aren’t the expected ones.');

  let backupKey: Uint8Array | null = null;
  let rootKey: Uint8Array | null;
  try {
    backupKey = deriveKey(normalizePassphrase(passphrase), row.kdfSalt, params);
    rootKey = open(backupKey, row.sealedRootKey.nonce, row.sealedRootKey.ciphertext, aad.keyBackup(row.cryptoKeyId));
  } catch (error) {
    if (isOutOfMemory(error)) throw new ReaderError('out-of-memory');
    throw error;
  } finally {
    wipe(backupKey);
  }
  if (!rootKey) throw new ReaderError('damaged', 'The key row doesn’t open with the passphrase that opened the backup.');
  return rootKey;
}

export class KeyRing {
  private readonly rows = new Map<string, { sealedKey: PackedParts; checksum: string | null }>();
  private readonly opened = new Map<string, Uint8Array | null>();
  private readonly rootKey: Uint8Array;

  constructor(db: BackupDatabase, rootKey: Uint8Array) {
    this.rootKey = rootKey;
    for (const row of db.all(
      `SELECT id, encrypted_key, checksum FROM crypto_keys WHERE type = 'data_encryption_key'`,
    )) {
      const id = asString(row.id);
      const encryptedKey = asBytes(row.encrypted_key);
      const split = encryptedKey ? splitPacked(encryptedKey) : null;
      const sum = asBytes(row.checksum);
      if (id && split?.ok) {
        this.rows.set(id, { sealedKey: split.parts, checksum: sum ? toHex(sum) : null });
      }
    }
  }

  /** Null when the key is missing, does not open, or fails its checksum. */
  dataKey(cryptoKeyId: string): Uint8Array | null {
    if (this.opened.has(cryptoKeyId)) return this.opened.get(cryptoKeyId) ?? null;
    const row = this.rows.get(cryptoKeyId);
    let key: Uint8Array | null = null;
    if (row) {
      key = open(this.rootKey, row.sealedKey.nonce, row.sealedKey.ciphertext, aad.dataKey(cryptoKeyId));
      if (key && row.checksum !== null && checksum(key) !== row.checksum) {
        wipe(key);
        key = null;
      }
    }
    this.opened.set(cryptoKeyId, key);
    return key;
  }

  wipe(): void {
    for (const key of this.opened.values()) wipe(key);
    this.opened.clear();
    wipe(this.rootKey);
  }
}
