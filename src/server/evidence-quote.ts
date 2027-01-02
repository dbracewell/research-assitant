type FoldedCharacter = {
  value: string;
  // Range of the source character in the original text.
  start: number;
  end: number;
};

const IGNORED = /[\s\u00AD\u200B-\u200D\u2060\uFEFF]/u;
const LETTER = /\p{L}/u;

function foldPunctuation(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201A\u201B\u2032`]/gu, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/gu, '"')
    .replace(/[\u2010-\u2015\u2212]/gu, '-');
}

/**
 * Reduce text to the characters that carry its wording, each with its place in
 * the original. Whitespace, ligatures, and the style of quotes and dashes come
 * from PDF typesetting. Hyphens between letters are dropped because a hyphen at
 * a line end may or may not belong to the word. Letter case, digits, and all
 * other punctuation still count.
 */
function foldText(text: string): FoldedCharacter[] {
  const folded: FoldedCharacter[] = [];
  let start = 0;
  for (const character of text) {
    const end = start + character.length;
    // Fold punctuation first: NFKD splits some marks, such as a double prime.
    for (const value of foldPunctuation(character).normalize('NFKD')) {
      if (!IGNORED.test(value)) folded.push({ value, start, end });
    }
    start = end;
  }
  return folded.filter((character, index) => !(
    character.value === '-'
    && LETTER.test(folded[index - 1]?.value ?? '')
    && LETTER.test(folded[index + 1]?.value ?? '')
  ));
}

/** Remove quotation marks and ellipses that a model put around its quote. */
function unwrapQuote(quote: string): string {
  return quote
    .replace(/^(?:["'\u2018\u201C\s\u2026]|\.{3})+/u, '')
    .replace(/(?:["'\u2019\u201D\s\u2026]|\.{3})+$/u, '');
}

/**
 * Find a quote on a page, tolerating only differences in PDF typesetting.
 * Returns the passage exactly as the page has it, or null if it is not there.
 */
export function findPageQuote(pageText: string, quote: string): string | null {
  if (pageText.includes(quote)) return quote;

  const wanted = foldText(unwrapQuote(quote)).map(character => character.value);
  if (wanted.length === 0) return null;
  const page = foldText(pageText);
  const first = page.findIndex((_, offset) =>
    wanted.every((value, index) => page[offset + index]?.value === value));
  if (first === -1) return null;
  return pageText.slice(page[first].start, page[first + wanted.length - 1].end);
}
