import { describe, it, expect } from 'vitest';
import { normalizeText, truncateText, MAX_EXTRACTED_CHARS } from './extraction.js';

describe('extraction text normalization', () => {
  it('removes null bytes and collapses whitespace', () => {
    const raw = 'Hello\u0000  world\n\n\n  test';
    const normalized = normalizeText(raw);
    expect(normalized).toBe('Hello world\n\ntest');
  });

  it('collapses multiple spaces and tabs', () => {
    const raw = 'a  b\tc';
    expect(normalizeText(raw)).toBe('a b c');
  });

  it('truncates to character budget cleanly', () => {
    const long = 'a '.repeat(100000);
    const truncated = truncateText(long, MAX_EXTRACTED_CHARS);
    expect(truncated.length).toBeLessThanOrEqual(MAX_EXTRACTED_CHARS + 1); // + ellipsis
    expect(truncated.endsWith('…')).toBe(true);
  });

  it('does not truncate short text', () => {
    const short = 'short text';
    expect(truncateText(short, 100)).toBe(short);
  });
});
