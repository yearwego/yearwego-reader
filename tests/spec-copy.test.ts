import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const appDir = process.env.YEARWEGO_APP_DIR;

describe.skipIf(!appDir)('the spec copies', () => {
  it.each(['v1.md', 'vectors.json'])('spec/%s matches the app’s copy byte for byte', (name) => {
    const ours = readFileSync(new URL(`../spec/${name}`, import.meta.url));
    const theirs = readFileSync(join(appDir!, 'docs', 'archive-format', name));
    expect(ours.equals(theirs)).toBe(true);
  });
});
