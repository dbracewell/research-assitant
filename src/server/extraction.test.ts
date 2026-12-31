import { describe, it, expect } from 'vitest';
import { normalizeText, truncateText, fetchErrorMessage, MAX_EXTRACTED_CHARS } from './extraction.js';

describe('fetchErrorMessage', () => {
  it('unwraps undici "fetch failed" to the deepest cause message', () => {
    const inner = new Error('connect ECONNREFUSED 127.0.0.1:3128');
    const outer = new Error('fetch failed', { cause: inner });
    expect(fetchErrorMessage(outer, 'fallback')).toBe('connect ECONNREFUSED 127.0.0.1:3128');
  });

  it('unwraps nested causes until the message stops changing', () => {
    const inner = new Error('socket hang up');
    const mid = new Error('fetch failed', { cause: inner });
    const outer = new Error('fetch failed', { cause: mid });
    expect(fetchErrorMessage(outer, 'fallback')).toBe('socket hang up');
  });

  it('keeps a plain error message', () => {
    expect(fetchErrorMessage(new Error('HTTP 404 Not Found'), 'fallback')).toBe('HTTP 404 Not Found');
  });

  it('returns the fallback for non-Error values and empty messages', () => {
    expect(fetchErrorMessage(null, 'fallback')).toBe('fallback');
    expect(fetchErrorMessage(new Error(''), 'fallback')).toBe('fallback');
  });
});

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
