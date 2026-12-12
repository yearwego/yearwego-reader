import { describe, expect, it } from 'vitest';
import { ReaderError } from '../src/core';
import { isOutOfMemory } from '../src/core/errors';

describe('what each failure says', () => {
  it('names an incomplete file, one of two files, an older backup, and a file the browser can’t read', () => {
    expect(new ReaderError('incomplete').message).toBe(
      'This copy of your backup is incomplete, so it can’t be opened. Copy or download the file again, then choose the new copy.',
    );
    expect(new ReaderError('needs-both-files').message).toBe(
      'That’s one of your backup’s two files. Choose both at once: the one that ends in .yearwego.header.json and the one that ends in .yearwego.data.encrypted.',
    );
    expect(new ReaderError('older-backup').message).toBe(
      'This backup was made by an earlier test build of YearWeGo, and it no longer opens. Make a new backup in the app.',
    );
    expect(new ReaderError('unreadable-file').message).toBe(
      'Your browser couldn’t read the file. Check that it’s on this computer and that there’s free disk space and memory, then try again.',
    );
  });

  it('says how much room a large backup needs when memory runs out', () => {
    expect(new ReaderError('out-of-memory').message).toBe(
      'This computer ran out of memory for this page. Close other tabs and windows, then try again. A backup with years of recordings needs a few gigabytes free.',
    );
  });

  it('names libsodium’s allocation failure as out of memory', () => {
    expect(isOutOfMemory({ message: '_malloc() failed', length: 1048592 })).toBe(true);
    expect(isOutOfMemory({})).toBe(false);
    expect(isOutOfMemory(new Error('invalid usage'))).toBe(false);
  });
});
