import { PDFParse } from 'pdf-parse';
import Database from 'better-sqlite3';
import { getDb, type ExtractedPage } from '../db/index.js';

export const PDF_DOWNLOAD_TIMEOUT_MS = Number(process.env.PDF_DOWNLOAD_TIMEOUT_MS ?? 30000);
export const PDF_MAX_SIZE_BYTES = Number(process.env.PDF_MAX_SIZE_BYTES ?? 25 * 1024 * 1024);
// Kept as a compatibility export for callers that used the old text budget.
// PDF extraction itself no longer applies this limit.
export const MAX_EXTRACTED_CHARS = Number(process.env.MAX_EXTRACTED_CHARS ?? 120000);

export type ExtractionResult = {
  success: boolean;
  pageCount?: number;
  wordCount?: number;
  text?: string;
  pages?: ExtractedPage[];
  error?: string;
};

export type ExtractedPdf = {
  text: string;
  pages: ExtractedPage[];
  pageCount: number;
  wordCount: number;
};

export class PDFExtractionError extends Error {
  constructor(message: string) {
    super(`PDF extraction failed: ${message}`);
    this.name = 'PDFExtractionError';
  }
}

export function normalizeText(raw: string): string {
  // Remove null bytes
  let s = raw.replace(/\0/g, '');
  // Collapse whitespace (including newlines) to single spaces? Keep paragraphs.
  // Collapse multiple spaces/tabs/newlines to single newline
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\r?\n[ \t]*/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  s = s.trim();
  return s;
}

export function truncateText(s: string, maxChars: number): string {
  if (s.length <= maxChars) return s;
  // Truncate cleanly at last space before limit
  const cut = s.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut) + '…';
}

/** Normalize each parser page independently so page boundaries survive. */
export function normalizeExtractedPages(
  rawPages: Array<{ num: number; text: string }>,
): ExtractedPage[] {
  return rawPages.map(page => ({
    page: page.num,
    text: normalizeText(page.text),
  }));
}

/** Add stable page markers to the internal, complete analysis text. */
export function formatExtractedText(pages: ExtractedPage[]): string {
  return pages
    .map(page => `--- Page ${page.page} ---\n${page.text}`)
    .join('\n\n')
    .trim();
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function countExtractedWords(pages: ExtractedPage[]): number {
  return pages.reduce((total, page) => total + countWords(page.text), 0);
}

/**
 * A page full of punctuation or replacement characters is not useful paper
 * text. Image-only scans commonly take this path because PDF.js returns no
 * text items for their rasterized pages.
 */
export function hasReadableExtractedText(pages: ExtractedPage[]): boolean {
  const text = pages.map(page => page.text).join(' ');
  return /[\p{L}\p{N}]/u.test(text) && countExtractedWords(pages) > 0;
}

// Node's undici reports proxy-tunnel refusals as a bare "fetch failed"
// TypeError; its `cause` carries the real reason (e.g. "connect ECONNREFUSED",
// "fetch failed" again, or a proxy HTTP error). Surface the deepest cause so
// a failed extraction names what actually happened instead of "fetch failed".
export function fetchErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) {
    return fallback;
  }
  let message = err.message;
  let cause: unknown = err.cause;
  let depth = 0;
  // Follow the cause chain to its last non-empty message. Undici may repeat
  // "fetch failed" at every level, so duplicate messages do not stop the walk.
  while (cause instanceof Error && depth < 5) {
    if (cause.message) {
      message = cause.message;
    }
    cause = cause.cause;
    depth++;
  }
  return message || fallback;
}

export async function downloadPdf(url: string): Promise<Buffer> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PDF_DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'ResearchAssistant/1.0 (+https://research-assistant.local)',
        'Accept': 'application/pdf',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('pdf')) {
      // Might still be pdf but header wrong; we'll check later
      // But per requirement reject non-PDF responses
      // We'll allow if content-type missing? Be strict.
      if (contentType && !contentType.toLowerCase().includes('application/pdf')) {
        throw new Error(`Invalid content-type: ${contentType}`);
      }
    }
    const contentLength = res.headers.get('content-length');
    if (contentLength) {
      const len = Number(contentLength);
      if (!Number.isNaN(len) && len > PDF_MAX_SIZE_BYTES) {
        throw new Error(`File size ${len} exceeds maximum ${PDF_MAX_SIZE_BYTES}`);
      }
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body?.getReader();
    if (!reader) {
      throw new Error('No response body');
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.length;
        if (total > PDF_MAX_SIZE_BYTES) {
          throw new Error(`File size exceeds maximum ${PDF_MAX_SIZE_BYTES}`);
        }
        chunks.push(value);
      }
    }
    const buffer = Buffer.concat(chunks.map(c => Buffer.from(c)));
    // Final size check
    if (buffer.length > PDF_MAX_SIZE_BYTES) {
      throw new Error(`File size ${buffer.length} exceeds maximum ${PDF_MAX_SIZE_BYTES}`);
    }
    // Basic PDF magic check
    if (buffer.length < 4 || buffer.toString('ascii', 0, 4) !== '%PDF') {
      throw new PDFExtractionError('downloaded file is not a PDF');
    }
    return buffer;
  } finally {
    clearTimeout(timeout);
  }
}

export async function extractPdfBuffer(buffer: Buffer): Promise<ExtractedPdf> {
  let parser: PDFParse | undefined;
  try {
    parser = new PDFParse({ data: buffer });
    // Ask for the parser's page-level result rather than relying on its
    // concatenated text. An empty pageJoiner prevents duplicate markers.
    const textResult = await parser.getText({ pageJoiner: '' });
    const pageCount = textResult.total;
    if (pageCount <= 0 || textResult.pages.length !== pageCount) {
      throw new PDFExtractionError('no pages could be extracted');
    }

    const pages = normalizeExtractedPages(textResult.pages);
    if (!hasReadableExtractedText(pages)) {
      throw new PDFExtractionError(
        'no readable text was extracted (the PDF may be empty, garbled, or scanned/image-only)',
      );
    }

    return {
      // Do not apply MAX_EXTRACTED_CHARS here: later experiments, limitations,
      // and conclusions must remain available to analysis.
      text: formatExtractedText(pages),
      pages,
      pageCount,
      wordCount: countExtractedWords(pages),
    };
  } catch (cause) {
    if (cause instanceof PDFExtractionError) throw cause;
    const detail = fetchErrorMessage(cause, 'unknown parser error');
    throw new PDFExtractionError(`invalid or corrupt PDF (${detail})`);
  } finally {
    if (parser) {
      try {
        await parser.destroy();
      } catch {
        // The extraction result or its specific error is more useful than a
        // cleanup failure after the parser has finished.
      }
    }
  }
}

export async function extractPaperById(paperId: number, db?: Database.Database): Promise<ExtractionResult> {
  const database = db ?? getDb();
  const paper = database.prepare(`SELECT id, pdf_url, extraction_status FROM papers WHERE id = ?`).get(paperId) as { pdf_url: string | null } | undefined;
  if (!paper) {
    return { success: false, error: 'Paper not found' };
  }
  if (!paper.pdf_url) {
    database.prepare(`
      UPDATE papers
      SET extraction_status = ?, extraction_error = ?, extracted_text = NULL,
          extracted_pages_json = NULL, page_count = NULL, word_count = NULL
      WHERE id = ?
    `).run('failed', 'No PDF URL', paperId);
    return { success: false, error: 'No PDF URL' };
  }
  // A retry starts with no stale text. In particular, a failed download must
  // not leave an older extraction available to the analysis endpoint.
  database.prepare(`
    UPDATE papers
    SET extraction_status = ?, extraction_error = NULL, extracted_text = NULL,
        extracted_pages_json = NULL, page_count = NULL, word_count = NULL
    WHERE id = ?
  `).run('pending', paperId);
  try {
    const buffer = await downloadPdf(paper.pdf_url);
    const { text, pages, pageCount, wordCount } = await extractPdfBuffer(buffer);
    database.prepare(`
      UPDATE papers
      SET extraction_status = ?, page_count = ?, word_count = ?, extracted_text = ?,
          extracted_pages_json = ?, extraction_error = NULL
      WHERE id = ?
    `).run('extracted', pageCount, wordCount, text, JSON.stringify(pages), paperId);
    return { success: true, pageCount, wordCount, text, pages };
  } catch (err) {
    const msg = fetchErrorMessage(err, 'Unknown error');
    database.prepare(`
      UPDATE papers
      SET extraction_status = ?, extraction_error = ?, extracted_text = NULL,
          extracted_pages_json = NULL, page_count = NULL, word_count = NULL
      WHERE id = ?
    `).run('failed', msg, paperId);
    return { success: false, error: msg };
  }
}
