export type ReaderErrorCode =
  | 'not-a-backup'
  | 'unsupported-version'
  | 'wrong-passphrase'
  | 'damaged'
  | 'out-of-memory'
  | 'incomplete'
  | 'needs-both-files'
  | 'older-backup'
  | 'unreadable-file';

const MESSAGES: Record<ReaderErrorCode, string> = {
  'not-a-backup':
    'This doesn’t look like a YearWeGo backup. Choose the file that ends in .yearwego.backup.zip.',
  'unsupported-version':
    'This backup was made by a newer version of YearWeGo than this reader understands. Look for a newer copy of the reader.',
  'wrong-passphrase':
    'That passphrase didn’t open this backup. Check each word and the dashes between them, then try again. If it’s right, the file may be damaged.',
  damaged: 'Part of this backup is damaged and can’t be read.',
  'out-of-memory':
    'This computer ran out of memory for this page. Close other tabs and windows, then try again. A backup with years of recordings needs a few gigabytes free.',
  incomplete:
    'This copy of your backup is incomplete, so it can’t be opened. Copy or download the file again, then choose the new copy.',
  'needs-both-files':
    'That’s one of your backup’s two files. Choose both at once: the one that ends in .yearwego.header.json and the one that ends in .yearwego.data.encrypted.',
  'older-backup':
    'This backup was made by an earlier test build of YearWeGo, and it no longer opens. Make a new backup in the app.',
  'unreadable-file':
    'Your browser couldn’t read the file. Check that it’s on this computer and that there’s free disk space and memory, then try again.',
};

export class ReaderError extends Error {
  readonly code: ReaderErrorCode;
  readonly detail: string | null;

  constructor(code: ReaderErrorCode, detail: string | null = null) {
    super(MESSAGES[code]);
    this.name = 'ReaderError';
    this.code = code;
    this.detail = detail;
  }
}

export function isOutOfMemory(error: unknown): boolean {
  if (error instanceof RangeError) return true;
  return /out of memory|Cannot enlarge memory|allocation failed|Aborted\(OOM\)|_malloc\(\) failed/i.test(messageOf(error));
}

function messageOf(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return String(error);
}
