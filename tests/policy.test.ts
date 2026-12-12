import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTENT_SECURITY_POLICY } from '../vite.config.ts';

describe('content security policy', () => {
  it('the served policy is the page’s policy plus frame-ancestors', () => {
    const toml = readFileSync('netlify.toml', 'utf8');
    const served = /^\s*Content-Security-Policy = "([^"]*)"$/m.exec(toml)?.[1];
    expect(served).toBe(`${CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`);
  });

  it('the policy blocks WebRTC', () => {
    expect(CONTENT_SECURITY_POLICY.split('; ')).toContain("webrtc 'block'");
  });
});
