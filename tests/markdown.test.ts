import { describe, expect, it } from 'vitest';
import { inlineText, quoteLines } from '../src/core/markdown';

describe('text in logbook.md', () => {
  it('keeps a name with Markdown and HTML as plain text', () => {
    const line = inlineText('![x](https://example.invalid/a.png) <img src=x>\n\n# Heading');
    expect(line).not.toMatch(/[\r\n]/);
    expect(line).toContain('\\[x\\]');
    expect(line).toContain('\\<img');
    expect(line).not.toMatch(/^\s*#/);
  });

  it('keeps every line of an entry inside its quote', () => {
    const quoted = quoteLines('a\r\r# b\n1. c\r\n- d');
    expect(quoted.split('\n')).toEqual(['> a', '>', '> \\# b', '> 1\\. c', '> \\- d']);
  });

  it('leaves ordinary words alone', () => {
    expect(inlineText('Ran 5 km. Felt good, Q&A at 7')).toBe('Ran 5 km. Felt good, Q&A at 7');
    expect(quoteLines('Ran 5 km.\nFelt good.')).toBe('> Ran 5 km.\n> Felt good.');
  });

  it('keeps an entity as typed', () => {
    expect(inlineText('&amp; and &#60;')).toBe('\\&amp; and \\&#60;');
  });
});
