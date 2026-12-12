import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_SECURITY_POLICY } from '../vite.config.ts';

const MARKUP_SINKS = /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|srcdoc)\b|document\.write/;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : [path];
  });
}

describe('content security policy', () => {
  it('the served policy is the page’s policy plus frame-ancestors', () => {
    const toml = readFileSync('netlify.toml', 'utf8');
    const served = /^\s*Content-Security-Policy = "([^"]*)"$/m.exec(toml)?.[1];
    expect(served).toBe(`${CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`);
  });

  it('the policy blocks WebRTC', () => {
    expect(CONTENT_SECURITY_POLICY.split('; ')).toContain("webrtc 'block'");
  });

  it('builds the page from text nodes, never from markup', () => {
    const files = sourceFiles('src');
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(MARKUP_SINKS.exec(readFileSync(file, 'utf8'))?.[0], file).toBeUndefined();
    }
  });
});
