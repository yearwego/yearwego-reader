import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name: string) => readFileSync(path.join(root, name), 'utf8');

describe('the page', () => {
  it('asks not to be translated', () => {
    for (const name of ['index.html', 'dist/yearwego-reader.html']) {
      const page = read(name);
      expect(page, name).toContain('<html lang="en" translate="no" class="notranslate">');
      expect(page, name).toContain('<meta name="google" content="notranslate" />');
    }
  });

  it('closes a backup when it is left', () => {
    const source = read('src/ui/main.ts');
    expect(source).toContain("window.addEventListener('pagehide', renderStart);");
    expect(source).toMatch(/window\.addEventListener\('pageshow'/);
  });

  it('the built page closes a backup when it is left', () => {
    const page = read('dist/yearwego-reader.html');
    expect(page).toMatch(/addEventListener\(["']pagehide["'], ?renderStart\)/);
    expect(page).toMatch(/addEventListener\(["']pageshow["']/);
  });
});
