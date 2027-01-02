import { describe, expect, it } from 'vitest';
import type { Paper } from '../db/index.js';
import { toPaperResponse } from './responses.js';

describe('paper API response DTO', () => {
  it('retains UI metadata and statuses without exposing extracted text', () => {
    const row: Paper = {
      id: 7,
      interest_id: 3,
      source: 'arxiv',
      external_id: '2601.00007',
      doi: '10.1000/example',
      title: 'A paper with private full text',
      authors_json: JSON.stringify(['Alice', 'Bob']),
      abstract: 'Abstract metadata',
      published_at: '2026-01-01',
      pdf_url: 'https://example.org/paper.pdf',
      landing_url: 'https://example.org/paper',
      created_at: '2026-01-02T00:00:00Z',
      extraction_status: 'extracted',
      page_count: 12,
      word_count: 5000,
      extracted_text: 'FULL-PDF-TEXT-MUST-NOT-LEAK',
      extracted_pages_json: JSON.stringify([
        { page: 1, text: 'First page excerpt' },
        { page: 2, text: 'Last page excerpt with the conclusion' },
      ]),
      extraction_error: null,
      analysis_status: 'analyzed',
      summary: 'A useful summary',
      analysis_error: null,
      dismissed: 0,
      note: 'Read this next',
    };

    const response = toPaperResponse(row);
    expect(response).not.toHaveProperty('extracted_text');
    expect(response).not.toHaveProperty('extracted_pages_json');
    expect(response).not.toHaveProperty('authors_json');
    expect(response).toMatchObject({
      id: 7,
      interest_id: 3,
      authors: ['Alice', 'Bob'],
      extraction_status: 'extracted',
      analysis_status: 'analyzed',
      page_count: 12,
      word_count: 5000,
      extraction_preview: {
        pages: [
          { page: 1, text: 'First page excerpt', truncated: false },
          { page: 2, text: 'Last page excerpt with the conclusion', truncated: false },
        ],
        truncated: false,
      },
      summary: 'A useful summary',
      dismissed: 0,
      note: 'Read this next',
    });
    expect(JSON.stringify(response)).not.toContain('FULL-PDF-TEXT-MUST-NOT-LEAK');
    expect(row.extracted_text).toBe('FULL-PDF-TEXT-MUST-NOT-LEAK');
  });

  it('bounds long-page previews without hiding the ending or leaking the middle', () => {
    const omittedMiddle = 'SECRET-MIDDLE '.repeat(100);
    const pageText = `Opening ${'filler '.repeat(100)}${omittedMiddle}${'filler '.repeat(100)}CONCLUSION-AT-END`;
    const row: Paper = {
      id: 9,
      interest_id: 3,
      source: 'arxiv',
      external_id: '2601.00009',
      doi: null,
      title: 'Long paper',
      authors_json: '[]',
      abstract: null,
      published_at: null,
      pdf_url: null,
      landing_url: null,
      created_at: '2026-01-02T00:00:00Z',
      extraction_status: 'extracted',
      page_count: 1,
      word_count: 1000,
      extracted_text: pageText,
      extracted_pages_json: JSON.stringify([{ page: 4, text: pageText }]),
      extraction_error: null,
    };

    const response = toPaperResponse(row);
    expect(response.extraction_preview?.pages[0]).toMatchObject({ page: 4, truncated: true });
    expect(response.extraction_preview?.pages[0].text).toContain('CONCLUSION-AT-END');
    expect(JSON.stringify(response)).not.toContain('SECRET-MIDDLE');
    expect(response).not.toHaveProperty('extracted_text');
    expect(response).not.toHaveProperty('extracted_pages_json');
  });

  it('handles malformed stored author metadata without failing a list response', () => {
    const row: Paper = {
      id: 8,
      interest_id: 3,
      source: 'openalex',
      external_id: 'W8',
      doi: null,
      title: 'Paper',
      authors_json: 'not json',
      abstract: null,
      published_at: null,
      pdf_url: null,
      landing_url: null,
      created_at: '2026-01-02T00:00:00Z',
    };
    expect(toPaperResponse(row).authors).toEqual([]);
  });
});
