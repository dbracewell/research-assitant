import { afterEach, describe, it, expect, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import {
  normalizeText,
  truncateText,
  fetchErrorMessage,
  MAX_EXTRACTED_CHARS,
  extractPdfBuffer,
  countExtractedWords,
  downloadPdf,
  PDF_DOWNLOAD_TIMEOUT_MS,
  PDF_MAX_SIZE_BYTES,
} from './extraction.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function makePdf(pageTexts: string[]): Promise<Buffer> {
  const doc = new PDFDocument();
  const chunks: Buffer[] = [];
  doc.on('data', chunk => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  pageTexts.forEach((text, index) => {
    if (index > 0) doc.addPage();
    doc.text(text);
  });
  doc.end();
  return done;
}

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

describe('page-aware PDF extraction', () => {
  it('retains every page, page boundaries, and counts from the extracted pages', async () => {
    const result = await extractPdfBuffer(await makePdf([
      'First page introduction.',
      'Experiments and results.',
      'Limitations at the end. Conclusion follows.',
    ]));

    expect(result.pageCount).toBe(3);
    expect(result.pages).toEqual([
      { page: 1, text: 'First page introduction.' },
      { page: 2, text: 'Experiments and results.' },
      { page: 3, text: 'Limitations at the end. Conclusion follows.' },
    ]);
    expect(result.wordCount).toBe(countExtractedWords(result.pages));
    expect(result.text).toContain('--- Page 1 ---\nFirst page introduction.');
    expect(result.text).toContain('--- Page 3 ---\nLimitations at the end. Conclusion follows.');
    expect(result.text.indexOf('First page introduction.')).toBeLessThan(result.text.indexOf('Limitations at the end.'));
  });

  it('keeps the complete normalized text beyond the old character limit', async () => {
    const pages = Array.from({ length: 130 }, (_, index) => {
      const line = `Page ${index + 1} ${'alpha beta gamma '.repeat(5)}`;
      return Array(10).fill(line).join('\n');
    });
    const result = await extractPdfBuffer(await makePdf(pages));

    expect(result.pageCount).toBe(130);
    expect(result.pages).toHaveLength(130);
    expect(result.pages.map(page => page.page)).toEqual(Array.from({ length: 130 }, (_, index) => index + 1));
    expect(result.text.length).toBeGreaterThan(MAX_EXTRACTED_CHARS);
    expect(result.text).toContain('--- Page 130 ---');
    expect(result.text).not.toContain('…');
  }, 30000);

  it('rejects an image-only or empty PDF with a specific extraction error', async () => {
    await expect(extractPdfBuffer(await makePdf(['']))).rejects.toThrow(/no readable text.*scanned\/image-only/i);
  });

  it('rejects garbage PDF input with a specific extraction error', async () => {
    await expect(extractPdfBuffer(Buffer.from('not a pdf'))).rejects.toThrow(/invalid or corrupt PDF/i);
  });

  it('rejects text without readable letters or numbers', async () => {
    await expect(extractPdfBuffer(await makePdf(['!!! ??? ...']))).rejects.toThrow(/no readable text/i);
  });
});

describe('download protections', () => {
  it('retains the declared download size limit', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Length': String(PDF_MAX_SIZE_BYTES + 1),
      },
    })));

    await expect(downloadPdf('https://example.org/too-large.pdf')).rejects.toThrow(/exceeds maximum/i);
  });

  it('labels a non-PDF payload as an extraction failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not a pdf', {
      status: 200,
      headers: { 'Content-Type': 'application/pdf' },
    })));

    await expect(downloadPdf('https://example.org/not-a-pdf.pdf')).rejects.toThrow(/PDF extraction failed: downloaded file is not a PDF/i);
  });

  it('retains the download abort timeout', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_input: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('download aborted')));
    })));

    const pending = downloadPdf('https://example.org/slow.pdf');
    const assertion = expect(pending).rejects.toThrow('download aborted');
    await vi.advanceTimersByTimeAsync(PDF_DOWNLOAD_TIMEOUT_MS);
    await assertion;
  });
});
