import { describe, expect, it } from 'vitest';
import { parseHeader } from '../src/core/archive';
import { KDF_V1 } from '../src/core/crypto';
import { vectors } from './helpers';

const headerJson: string = vectors().archive.header_json;

function headerWith(kdfParams: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ...JSON.parse(headerJson), kdfParams }));
}

describe('the key-stretching settings in a backup’s header', () => {
  it('accepts the key-stretching settings every backup is written with', () => {
    expect(parseHeader(new TextEncoder().encode(headerJson)).kdfParams).toEqual(KDF_V1);
  });

  it.each([
    ['ten passes over 1 GiB', { ...KDF_V1, opsLimit: 10, memLimit: 1_073_741_824 }],
    ['one pass over 8 KiB', { ...KDF_V1, opsLimit: 1, memLimit: 8192 }],
    ['four passes', { ...KDF_V1, opsLimit: 4 }],
    ['a byte more memory', { ...KDF_V1, memLimit: 268_435_457 }],
    ['no algorithm', { keyLength: 32, opsLimit: 3, memLimit: 268_435_456 }],
  ])('refuses other key-stretching settings: %s', (_, kdfParams) => {
    expect(() => parseHeader(headerWith(kdfParams))).toThrow(
      expect.objectContaining({ code: 'unsupported-version' }),
    );
  });
});
