import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database as DBType } from 'better-sqlite3';
import {
  createInterest,
  getDb,
  getRunById,
  listPapers,
  listRuns,
} from '../db/index.js';
import { app } from './index.js';
import { runPipelineForInterest, startPipelineRun } from './pipeline.js';

const ENV_KEYS = [
  'DB_PATH',
  'OPENALEX_API_URL',
  'ARXIV_API_URL',
  'ACL_ANTHOLOGY_API_URL',
  'LLM_API_KEY',
  'LLM_BASE_URL',
] as const;

type FetchHandler = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function openAlexResponse(): Response {
  return Response.json({
    results: [{
      id: 'https://openalex.org/W-run-lifecycle',
      doi: '10.1000/run-lifecycle',
      title: 'A fixture paper for run progress',
      publication_date: new Date().toISOString().slice(0, 10),
      authorships: [],
      open_access: { is_oa: true, oa_url: 'https://fixture.test/paper.pdf' },
      primary_location: {
        is_oa: true,
        pdf_url: 'https://fixture.test/paper.pdf',
        landing_page_url: 'https://fixture.test/paper',
      },
    }],
  });
}

function llmResponse(): Response {
  return Response.json({
    choices: [{
      message: {
        content: JSON.stringify({
          summary: 'A fixture summary grounded in the extracted PDF.',
          ideas: [{
            title: 'Fixture follow-up',
            gap_description: 'The fixture identifies a concrete gap.',
            proposed_followup: 'Evaluate the proposed follow-up.',
            evidence: {
              page: 1,
              section: 'Paper text',
              quote: 'A complete fixture paper used to verify extraction and analysis.',
            },
          }, {
            title: 'Second fixture follow-up',
            gap_description: 'The fixture identifies another concrete gap.',
            proposed_followup: 'Evaluate a second follow-up.',
            evidence: {
              page: 1,
              section: 'Paper text',
              quote: 'A complete fixture paper used to verify extraction and analysis.',
            },
          }],
        }),
      },
    }],
  });
}

function pdfResponse(buffer: Buffer): Response {
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: { 'Content-Type': 'application/pdf' },
  });
}

function makePdf(): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument();
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.text('A complete fixture paper used to verify extraction and analysis.');
    document.end();
  });
}

describe('discovery run lifecycle', () => {
  let directory: string;
  let db: DBType;
  let interestId: number;
  let pdf: Buffer;
  let savedEnv: Record<(typeof ENV_KEYS)[number], string | undefined>;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'research-run-lifecycle-'));
    savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]])) as typeof savedEnv;
    process.env.DB_PATH = join(directory, 'research.db');
    process.env.OPENALEX_API_URL = 'https://fixture.test/works';
    process.env.ARXIV_API_URL = 'https://fixture.test/arxiv';
    process.env.ACL_ANTHOLOGY_API_URL = 'https://fixture.test/acl';
    process.env.LLM_API_KEY = 'fixture-key';
    process.env.LLM_BASE_URL = 'https://fixture.test/llm';
    pdf = await makePdf();
    db = getDb();
    const interest = createInterest(db, {
      name: 'Run lifecycle',
      query: 'fixture',
      sources_enabled: JSON.stringify({ arxiv: false, openalex: true, acl_anthology: false }),
    });
    interestId = interest.id;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
    for (const key of ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });

  function useFetch(handler: FetchHandler): void {
    vi.stubGlobal('fetch', vi.fn(handler));
  }

  function successfulFixtureFetch(input: RequestInfo | URL): Promise<Response> {
    const url = String(input);
    if (url.startsWith('https://fixture.test/works')) return Promise.resolve(openAlexResponse());
    if (url === 'https://fixture.test/paper.pdf') return Promise.resolve(pdfResponse(pdf));
    if (url.startsWith('https://fixture.test/llm/')) return Promise.resolve(llmResponse());
    return Promise.reject(new Error(`Unexpected fixture URL: ${url}`));
  }

  it('starts promptly and conflicts across manual and scheduled triggers', async () => {
    let releaseSource!: () => void;
    const sourceGate = new Promise<void>(resolve => { releaseSource = resolve; });
    let sourceCalls = 0;
    useFetch(async input => {
      if (String(input).startsWith('https://fixture.test/works')) {
        sourceCalls++;
        await sourceGate;
      }
      return successfulFixtureFetch(input);
    });

    const started = startPipelineRun(db, interestId, 'manual');
    expect(started.kind).toBe('started');
    if (started.kind !== 'started') throw new Error('expected a started run');
    expect(started.runId).toBeGreaterThan(0);
    expect(getRunById(db, started.runId)?.status).toBe('running');

    const duplicate = startPipelineRun(db, interestId, 'scheduled');
    expect(duplicate.kind).toBe('conflict');
    if (duplicate.kind === 'conflict') expect(duplicate.activeRun?.id).toBe(started.runId);
    expect(sourceCalls).toBe(1);
    expect(listRuns(db, interestId)).toHaveLength(1);

    releaseSource();
    const result = await started.done;
    expect(result.success).toBe(true);
    expect(result.counts).toEqual({ papersFound: 1, pdfsExtracted: 1, papersAnalyzed: 1 });
    expect(getRunById(db, started.runId)).toMatchObject({
      status: 'completed',
      papers_found: 1,
      pdfs_extracted: 1,
      papers_analyzed: 1,
    });
  });

  it('keeps partial-source warnings and successful processing counts', async () => {
    db.prepare('UPDATE research_interests SET sources_enabled = ? WHERE id = ?').run(
      JSON.stringify({ arxiv: true, openalex: true, acl_anthology: false }),
      interestId,
    );
    useFetch(input => {
      if (String(input).startsWith('https://fixture.test/arxiv')) {
        return Promise.resolve(new Response('source unavailable', { status: 503 }));
      }
      return successfulFixtureFetch(input);
    });

    const result = await runPipelineForInterest(db, interestId, 'scheduled');
    expect(result.success).toBe(true);
    expect(result.counts).toEqual({ papersFound: 1, pdfsExtracted: 1, papersAnalyzed: 1 });
    expect(result.warnings).toEqual([{ source: 'arxiv', error: 'arXiv request failed with 503' }]);
    expect(listRuns(db, interestId)[0]).toMatchObject({
      trigger: 'scheduled',
      status: 'completed',
      papers_found: 1,
      pdfs_extracted: 1,
      papers_analyzed: 1,
      warnings: [{ source: 'arxiv', error: 'arXiv request failed with 503' }],
    });
  });

  it('fails an all-source outage and succeeds on a later run after repair', async () => {
    let sourceFails = true;
    useFetch(input => {
      if (String(input).startsWith('https://fixture.test/works') && sourceFails) {
        return Promise.resolve(new Response('source unavailable', { status: 503 }));
      }
      return successfulFixtureFetch(input);
    });

    const failed = await runPipelineForInterest(db, interestId, 'manual');
    expect(failed.success).toBe(false);
    expect(failed.counts).toEqual({ papersFound: 0, pdfsExtracted: 0, papersAnalyzed: 0 });
    expect(failed.warnings).toEqual([{ source: 'openalex', error: 'OpenAlex request failed with 503' }]);
    expect(listRuns(db, interestId)[0]).toMatchObject({
      status: 'failed',
      warnings: [{ source: 'openalex', error: 'OpenAlex request failed with 503' }],
    });

    sourceFails = false;
    const retried = await runPipelineForInterest(db, interestId, 'manual');
    expect(retried.success).toBe(true);
    expect(retried.counts).toEqual({ papersFound: 1, pdfsExtracted: 1, papersAnalyzed: 1 });
    expect(listRuns(db, interestId)).toHaveLength(2);
    expect(listRuns(db, interestId)[0]).toMatchObject({
      status: 'completed',
      papers_found: 1,
      pdfs_extracted: 1,
      papers_analyzed: 1,
      warnings: [],
    });
  });

  it('marks processing failures and returns non-2xx responses until retry succeeds', async () => {
    let llmFails = true;
    let pdfFails = false;
    useFetch(input => {
      const url = String(input);
      if (url.startsWith('https://fixture.test/llm/') && llmFails) {
        return Promise.resolve(new Response('LLM unavailable', { status: 500 }));
      }
      if (url === 'https://fixture.test/paper.pdf' && pdfFails) {
        return Promise.resolve(new Response('PDF unavailable', { status: 500 }));
      }
      return successfulFixtureFetch(input);
    });

    const result = await runPipelineForInterest(db, interestId, 'manual');
    expect(result.success).toBe(false);
    expect(result.counts).toEqual({ papersFound: 1, pdfsExtracted: 1, papersAnalyzed: 0 });
    expect(result.error).toContain('analysis of paper');
    expect(listRuns(db, interestId)[0]).toMatchObject({ status: 'failed', papers_found: 1, pdfs_extracted: 1, papers_analyzed: 0 });
    const paper = listPapers(db, interestId)[0];
    expect(paper.analysis_status).toBe('failed');

    pdfFails = true;
    const failedExtraction = await app.request(`/api/papers/${paper.id}/extract`, { method: 'POST' });
    expect(failedExtraction.status).toBe(502);
    expect(await failedExtraction.json()).toMatchObject({ success: false });

    pdfFails = false;
    const retryExtraction = await app.request(`/api/papers/${paper.id}/extract`, { method: 'POST' });
    expect(retryExtraction.status).toBe(200);
    expect(await retryExtraction.json()).toMatchObject({ success: true });

    const failedAnalysis = await app.request(`/api/papers/${paper.id}/analyze`, { method: 'POST' });
    expect(failedAnalysis.status).toBe(502);
    expect(await failedAnalysis.json()).toMatchObject({ success: false });

    llmFails = false;
    const retryAnalysis = await app.request(`/api/papers/${paper.id}/analyze`, { method: 'POST' });
    expect(retryAnalysis.status).toBe(200);
    expect(await retryAnalysis.json()).toMatchObject({ success: true, ideaCount: 2 });
  });
});
