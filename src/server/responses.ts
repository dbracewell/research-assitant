import { z } from 'zod';
import type { ExtractedPage, Paper } from '../db/index.js';

const storedPageSchema = z.object({
  page: z.number().int().positive(),
  text: z.string(),
});
const storedPagesSchema = z.array(storedPageSchema);

export type ExtractionPreviewPage = {
  page: number;
  text: string;
  truncated: boolean;
};

export type ExtractionPreview = {
  pages: ExtractionPreviewPage[];
  truncated: boolean;
};

/** The browser-facing paper shape. Database-only fields never cross this boundary. */
export type PaperResponse = Omit<Paper, 'authors_json' | 'extracted_text' | 'extracted_pages_json'> & {
  authors: string[];
  dismissed: number;
  extraction_preview: ExtractionPreview | null;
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

function parseExtractedPages(raw: string | null | undefined): ExtractedPage[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    const parsed = storedPagesSchema.safeParse(value);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const PREVIEW_HEAD_CHARS = 180;
const PREVIEW_TAIL_CHARS = 180;

function previewPage(page: ExtractedPage): ExtractionPreviewPage {
  if (page.text.length <= PREVIEW_HEAD_CHARS + PREVIEW_TAIL_CHARS) {
    return { page: page.page, text: page.text, truncated: false };
  }
  return {
    page: page.page,
    // Show both ends: a front-only excerpt would hide limitations and the
    // conclusion on long pages, while the complete page stays in the database.
    text: `${page.text.slice(0, PREVIEW_HEAD_CHARS)} … ${page.text.slice(-PREVIEW_TAIL_CHARS)}`,
    truncated: true,
  };
}

export function buildExtractionPreview(pages: ExtractedPage[]): ExtractionPreview {
  const previewPages = pages.map(previewPage);
  return {
    pages: previewPages,
    truncated: previewPages.some(page => page.truncated),
  };
}

export function toPaperResponse(paper: Paper): PaperResponse {
  const pages = parseExtractedPages(paper.extracted_pages_json);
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
    extraction_preview: pages.length > 0 ? buildExtractionPreview(pages) : null,
    extraction_error: paper.extraction_error ?? null,
    analysis_status: paper.analysis_status ?? null,
    summary: paper.summary ?? null,
    analysis_error: paper.analysis_error ?? null,
    dismissed: paper.dismissed ?? 0,
    note: paper.note ?? null,
  };
}
