/**
 * Return the canonical form used for DOI identity checks. DOI URLs and the
 * `doi:` prefix are transport details, not part of the identifier itself.
 */
export function normalizeDoi(doi: string | null | undefined): string | null {
  if (!doi) return null;
  let value = doi.trim();
  if (!value) return null;

  value = value.replace(/^doi:\s*/i, '');
  value = value.replace(/^(?:https?:\/\/)?(?:(?:dx|www)\.)?doi\.org\//i, '');
  // Also accept `doi: https://doi.org/...`, which occurs in imported records.
  value = value.replace(/^doi:\s*/i, '');
  value = value.replace(/^(?:https?:\/\/)?(?:(?:dx|www)\.)?doi\.org\//i, '');
  value = value.trim().toLowerCase();
  return value || null;
}

/**
 * Titles are matched by their meaningful letters and numbers. Punctuation,
 * case, and whitespace differences should not create another paper row.
 */
export function normalizeTitle(title: string | null | undefined): string {
  if (!title) return '';
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export type PaperIdentity = {
  doi?: string | null;
  title: string;
};

/** Match on either identity key, including when only one record has a DOI. */
export function paperMatches(left: PaperIdentity, right: PaperIdentity): boolean {
  const leftDoi = normalizeDoi(left.doi);
  const rightDoi = normalizeDoi(right.doi);
  if (leftDoi !== null && leftDoi === rightDoi) return true;
  // Compact the normalized words as well, so apostrophe and optional-space
  // variants (for example, "researcher's" and "researchers") share a key.
  const leftTitle = normalizeTitle(left.title).replace(/\s+/g, '');
  const rightTitle = normalizeTitle(right.title).replace(/\s+/g, '');
  return leftTitle !== '' && leftTitle === rightTitle;
}
