import { describe, expect, it } from 'vitest';
import { findPageQuote } from './evidence-quote.js';

describe('findPageQuote', () => {
  const page = [
    '4. Limitations',
    'We did not evaluate the ef\uFB01ciency of our ap-',
    'proach on long-',
    'context inputs, and the model\u2019s \u201Cglobal\u201D score fell by 1\u20135 points.',
  ].join('\n');

  it('returns the page wording when only PDF typesetting differs', () => {
    expect(findPageQuote(page, 'We did not evaluate the efficiency of our approach on long-context inputs'))
      .toBe('We did not evaluate the ef\uFB01ciency of our ap-\nproach on long-\ncontext inputs');
    expect(findPageQuote(page, 'the model\'s "global" score fell by 1-5 points.'))
      .toBe('the model\u2019s \u201Cglobal\u201D score fell by 1\u20135 points.');
  });

  it('ignores quotation marks and ellipses around the quote', () => {
    expect(findPageQuote(page, '"...score fell by 1-5 points..."')).toBe('score fell by 1\u20135 points');
  });

  it('rejects changed words, numbers, case, and spliced passages', () => {
    expect(findPageQuote(page, 'We did evaluate the efficiency')).toBeNull();
    expect(findPageQuote(page, 'score fell by 15 points')).toBeNull();
    expect(findPageQuote(page, 'we did not evaluate')).toBeNull();
    expect(findPageQuote(page, 'We did not evaluate ... long-context inputs')).toBeNull();
    expect(findPageQuote(page, '"..."')).toBeNull();
  });
});
