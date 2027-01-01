import type { Paper } from '../db/index.js';

/** The browser-facing paper shape. Database-only fields never cross this boundary. */
export type PaperResponse = Omit<Paper, 'authors_json' | 'extracted_text'> & {
  authors: string[];
  dismissed: number;
};

function parseAuthors(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .filter((author): author is string => typeof author === 'string')
      .map(author => author.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function toPaperResponse(paper: Paper): PaperResponse {
  return {
    id: paper.id,
    interest_id: paper.interest_id,
    source: paper.source,
    external_id: paper.external_id,
    doi: paper.doi ?? null,
    title: paper.title,
    authors: parseAuthors(paper.authors_json),
    abstract: paper.abstract ?? null,
    published_at: paper.published_at ?? null,
    pdf_url: paper.pdf_url ?? null,
    landing_url: paper.landing_url ?? null,
    created_at: paper.created_at,
    extraction_status: paper.extraction_status ?? null,
    page_count: paper.page_count ?? null,
    word_count: paper.word_count ?? null,
    extraction_error: paper.extraction_error ?? null,
    analysis_status: paper.analysis_status ?? null,
    summary: paper.summary ?? null,
    analysis_error: paper.analysis_error ?? null,
    dismissed: paper.dismissed ?? 0,
    note: paper.note ?? null,
  };
}
