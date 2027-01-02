import { PDFParse } from 'pdf-parse';
import Database from 'better-sqlite3';
import { getDb } from '../db/index.js';

export const PDF_DOWNLOAD_TIMEOUT_MS = Number(process.env.PDF_DOWNLOAD_TIMEOUT_MS ?? 30000);
export const PDF_MAX_SIZE_BYTES = Number(process.env.PDF_MAX_SIZE_BYTES ?? 25 * 1024 * 1024);
export const MAX_EXTRACTED_CHARS = Number(process.env.MAX_EXTRACTED_CHARS ?? 120000);

export type ExtractionResult = {
  success: boolean;
  pageCount?: number;
  wordCount?: number;
  text?: string;
  error?: string;
};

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
      throw new Error('Downloaded file is not a PDF');
    }
    return buffer;
  } finally {
    clearTimeout(timeout);
  }
}

export async function extractPdfBuffer(buffer: Buffer): Promise<{ text: string; pageCount: number }> {
  const parser = new PDFParse({ data: buffer });
  const textResult = await parser.getText();
  const rawText = typeof textResult.text === 'string' ? textResult.text : '';
  const normalized = normalizeText(rawText);
  const truncated = truncateText(normalized, MAX_EXTRACTED_CHARS);
  // PDFParse provides page count via getInfo
  let pageCount = 0;
  try {
    const info = await parser.getInfo();
    pageCount = info.total ?? 0;
  } catch {
    // fallback
    pageCount = 0;
  }
  return { text: truncated, pageCount };
}

export async function extractPaperById(paperId: number, db?: Database.Database): Promise<ExtractionResult> {
  const database = db ?? getDb();
  const paper = database.prepare(`SELECT id, pdf_url, extraction_status FROM papers WHERE id = ?`).get(paperId) as { pdf_url: string | null } | undefined;
  if (!paper) {
    return { success: false, error: 'Paper not found' };
  }
  if (!paper.pdf_url) {
    database.prepare(`UPDATE papers SET extraction_status = ?, extraction_error = ? WHERE id = ?`).run('failed', 'No PDF URL', paperId);
    return { success: false, error: 'No PDF URL' };
  }
  // Mark as pending
  database.prepare(`UPDATE papers SET extraction_status = ?, extraction_error = NULL WHERE id = ?`).run('pending', paperId);
  try {
    const buffer = await downloadPdf(paper.pdf_url);
    const { text, pageCount } = await extractPdfBuffer(buffer);
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    database.prepare(`
      UPDATE papers 
      SET extraction_status = ?, page_count = ?, word_count = ?, extracted_text = ?, extraction_error = NULL
      WHERE id = ?
    `).run('extracted', pageCount, wordCount, text, paperId);
    return { success: true, pageCount, wordCount, text };
  } catch (err) {
    const msg = fetchErrorMessage(err, 'Unknown error');
    database.prepare(`UPDATE papers SET extraction_status = ?, extraction_error = ? WHERE id = ?`).run('failed', msg, paperId);
    return { success: false, error: msg };
  }
}
