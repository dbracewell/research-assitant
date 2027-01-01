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
      extraction_error: null,
      analysis_status: 'analyzed',
      summary: 'A useful summary',
      analysis_error: null,
      dismissed: 0,
      note: 'Read this next',
    };

    const response = toPaperResponse(row);
    expect(response).not.toHaveProperty('extracted_text');
    expect(response).not.toHaveProperty('authors_json');
    expect(response).toMatchObject({
      id: 7,
      interest_id: 3,
      authors: ['Alice', 'Bob'],
      extraction_status: 'extracted',
      analysis_status: 'analyzed',
      page_count: 12,
      word_count: 5000,
      summary: 'A useful summary',
      dismissed: 0,
      note: 'Read this next',
    });
    expect(JSON.stringify(response)).not.toContain('FULL-PDF-TEXT-MUST-NOT-LEAK');
    expect(row.extracted_text).toBe('FULL-PDF-TEXT-MUST-NOT-LEAK');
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
