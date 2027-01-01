import { describe, expect, it } from 'vitest';
import { normalizeDoi, normalizeTitle, paperMatches } from './paper-identity.js';

describe('paper identity normalization', () => {
  it('normalizes DOI case and URL or doi prefixes', () => {
    expect(normalizeDoi('https://doi.org/10.1000/ABC')).toBe('10.1000/abc');
    expect(normalizeDoi('http://dx.doi.org/10.1000/ABC')).toBe('10.1000/abc');
    expect(normalizeDoi('https://www.doi.org/10.1000/ABC')).toBe('10.1000/abc');
    expect(normalizeDoi('DOI: 10.1000/ABC')).toBe('10.1000/abc');
    expect(normalizeDoi('doi:https://doi.org/10.1000/ABC')).toBe('10.1000/abc');
    expect(normalizeDoi(' 10.1000/ABC ')).toBe('10.1000/abc');
    expect(normalizeDoi(null)).toBeNull();
    expect(normalizeDoi(' ')).toBeNull();
  });

  it('normalizes title punctuation, case, and whitespace variants', () => {
    expect(normalizeTitle('  A Study: State-of-the-Art, Revisited!  ')).toBe('a study state of the art revisited');
    expect(normalizeTitle('a study state of the art revisited')).toBe('a study state of the art revisited');
    expect(normalizeTitle('A\nStudy\tState-of-the-Art Revisited')).toBe('a study state of the art revisited');
    expect(normalizeTitle('')).toBe('');
  });

  it('matches punctuation and optional-whitespace title variants', () => {
    expect(paperMatches(
      { title: "The Researcher's State-of-the-Art Study" },
      { title: 'the researchers state of the art study' },
    )).toBe(true);
    expect(paperMatches(
      { title: 'A Study' },
      { title: 'AStudy' },
    )).toBe(true);
  });
});
