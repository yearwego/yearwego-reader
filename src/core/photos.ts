import { aad, open, splitPacked } from './crypto';
import { asNumber, asString, type BackupDatabase } from './database';
import type { KeyRing } from './keys';

export type Photo = {
  id: string;
  /** Whose photo it is: a milestone shows its journey's when it has none of its own. */
  of: 'journey' | 'milestone';
  createdAt: number;
  width: number | null;
  height: number | null;
  /** Where the photo sits in its cover, 0 to 1 across and down; the middle when the app kept none. */
  focusX: number;
  focusY: number;
  /** The opened JPEG; null when the file is missing, damaged, or its key won't open. */
  jpeg: Uint8Array | null;
};

export type Photos = {
  journeys: Map<string, Photo>;
  milestones: Map<string, Photo>;
};

const unit = (value: number | null) => (value === null ? 0.5 : Math.min(1, Math.max(0, value)));

/** Archives from 2026-12-03 (spec §8.3): each photo is one `YWG1` file under its own key. */
export function readPhotos(
  db: BackupDatabase,
  keys: KeyRing,
  photoFiles: ReadonlyMap<string, Uint8Array>,
): Photos {
  const photos: Photos = { journeys: new Map(), milestones: new Map() };
  if (!db.hasTable('photos')) return photos;
  for (const row of db.all(
    `SELECT id, created_at, journey_id, milestone_id, crypto_key_id, src, width, height,
            focus_x, focus_y
     FROM photos`,
  )) {
    const id = asString(row.id);
    const keyId = asString(row.crypto_key_id);
    const src = asString(row.src);
    const journeyId = asString(row.journey_id);
    const milestoneId = asString(row.milestone_id);
    if (!id || !keyId || !src) continue;
    const photo: Photo = {
      id,
      of: milestoneId ? 'milestone' : 'journey',
      createdAt: asNumber(row.created_at) ?? 0,
      width: asNumber(row.width),
      height: asNumber(row.height),
      focusX: unit(asNumber(row.focus_x)),
      focusY: unit(asNumber(row.focus_y)),
      jpeg: openPhoto(keys, photoFiles.get(`photos/${src.split('/').pop()}`), id, keyId),
    };
    if (milestoneId) photos.milestones.set(milestoneId, photo);
    else if (journeyId) photos.journeys.set(journeyId, photo);
  }
  return photos;
}

function openPhoto(
  keys: KeyRing,
  sealed: Uint8Array | undefined,
  photoId: string,
  cryptoKeyId: string,
): Uint8Array | null {
  if (!sealed) return null;
  const split = splitPacked(sealed);
  const key = keys.dataKey(cryptoKeyId);
  if (!split.ok || !key) return null;
  return open(key, split.parts.nonce, split.parts.ciphertext, aad.photo(photoId, cryptoKeyId));
}

/** The CSS `object-position` that puts the focus point as near the cover's middle as the photo's
 *  edges allow, as the app does, for a photo filling a box of `boxAspect` (width / height). */
export function coverPhotoPosition(photo: Photo, boxAspect: number): { x: number; y: number } {
  const percent = (focus: number, overflow: number) => {
    if (overflow <= 1) return 50;
    return Math.round(Math.min(1, Math.max(0, (focus * overflow - 0.5) / (overflow - 1))) * 1000) / 10;
  };
  if (!photo.width || !photo.height) return { x: photo.focusX * 100, y: photo.focusY * 100 };
  const photoAspect = photo.width / photo.height;
  return photoAspect > boxAspect
    ? { x: percent(photo.focusX, photoAspect / boxAspect), y: 50 }
    : { x: 50, y: percent(photo.focusY, boxAspect / photoAspect) };
}
