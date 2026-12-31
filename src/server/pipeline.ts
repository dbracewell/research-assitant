import { Cron } from 'croner';
import type Database from 'better-sqlite3';
import { ArxivFetcher, OpenAlexFetcher, AclAnthologyFetcher, MAX_PAPERS_PER_SOURCE, DEFAULT_RECENCY_MONTHS, filterByRecency, type PaperSourceFetcher } from './fetchers.js';
import { extractPaperById } from './extraction.js';
import { analyzePaperById } from './analysis.js';
import { getInterestById, listPapers, createRun, finishRun, type RunStatus } from '../db/index.js';

const FETCHER_CLASSES: Record<string, new () => PaperSourceFetcher> = {
  arxiv: ArxivFetcher,
  openalex: OpenAlexFetcher,
  acl_anthology: AclAnthologyFetcher,
};

export const DEFAULT_SOURCES = { arxiv: true, openalex: true, acl_anthology: true };

// Override the recency window (in months) applied to search results; 0 keeps
// every result. Sources ask their APIs for recent results, and the pipeline
// drops anything older than the window so the list stays current.
export const RECENCY_MONTHS = Number(process.env.RECENCY_MONTHS ?? DEFAULT_RECENCY_MONTHS);

export type RunCounts = {
  papersFound: number;
  pdfsExtracted: number;
  papersAnalyzed: number;
};

export type PipelineResult = {
  success: boolean;
  counts: RunCounts;
  warnings: { source: string; error: string }[];
  error?: string;
};

/**
 * Validate a 5-field cron expression. Returns a human-readable error
 * message, or null when the expression is valid.
 */
export function validateCronExpression(expr: unknown): string | null {
  if (typeof expr !== 'string' || expr.trim() === '') {
    return 'Cron expression is required';
  }
  const trimmed = expr.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return `Cron expression must have exactly 5 fields (minute hour day month weekday), got ${fields.length}`;
  }
  try {
    new Cron(trimmed);
    return null;
  } catch (err) {
    return `Invalid cron expression: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function getNextRunTime(expr: string, from?: Date): Date | null {
  try {
    return new Cron(expr.trim()).nextRun(from ?? undefined);
  } catch {
    return null;
  }
}

/**
 * Run the full pipeline for an interest: fetch from enabled sources,
 * extract full PDF text and run LLM gap analysis on the new papers.
 * Records a row in the runs table with the given trigger.
 */
export async function runPipelineForInterest(
  db: Database.Database,
  interestId: number,
  trigger: 'scheduled' | 'manual',
): Promise<PipelineResult> {
  const runId = createRun(db, { interest_id: interestId, trigger });

  const fail = (error: string): PipelineResult => {
    finishRun(db, runId, {
      status: 'failed',
      papers_found: 0,
      pdfs_extracted: 0,
      papers_analyzed: 0,
      error_summary: error,
    });
    return { success: false, counts: { papersFound: 0, pdfsExtracted: 0, papersAnalyzed: 0 }, warnings: [], error };
  };

  const interest = getInterestById(db, interestId);
  if (!interest) {
    return fail('Interest not found');
  }

  let sourcesEnabled = { ...DEFAULT_SOURCES };
  if (interest.sources_enabled) {
    try {
      sourcesEnabled = { ...DEFAULT_SOURCES, ...JSON.parse(interest.sources_enabled) };
    } catch {
      sourcesEnabled = { ...DEFAULT_SOURCES };
    }
  }
  const enabledSources = Object.entries(sourcesEnabled)
    .filter(([, v]) => v)
    .map(([k]) => k as string);

  const fetchPromises = enabledSources.map(sourceKey => {
    const FetcherClass = FETCHER_CLASSES[sourceKey];
    if (!FetcherClass) {
      return Promise.resolve({ source: sourceKey, status: 'rejected' as const, reason: 'Unknown source' });
    }
    const fetcher = new FetcherClass();
    return fetcher.fetchPapers(interest.query, MAX_PAPERS_PER_SOURCE, RECENCY_MONTHS)
      .then(candidates => ({ source: sourceKey, status: 'fulfilled' as const, candidates }))
      .catch(err => ({ source: sourceKey, status: 'rejected' as const, reason: err instanceof Error ? err.message : 'Unknown error' }));
  });

  const results = await Promise.all(fetchPromises);

  const warnings: { source: string; error: string }[] = [];
  const allCandidates: { source: string; candidate: PaperCandidateLike }[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled') {
      for (const cand of filterByRecency(r.candidates, RECENCY_MONTHS)) {
        allCandidates.push({ source: r.source, candidate: cand });
      }
    } else {
      warnings.push({ source: r.source, error: r.reason });
    }
  }

  // Deduplicate by DOI or normalized title
  const normalizeTitle = (t: string) => t.toLowerCase().trim().replace(/\s+/g, ' ');
  const seen = new Map<string, boolean>();
  const unique: { source: string; candidate: PaperCandidateLike }[] = [];
  for (const { source, candidate } of allCandidates) {
    const key = candidate.doi ? `doi:${candidate.doi}` : `title:${normalizeTitle(candidate.title)}`;
    if (seen.has(key)) continue;
    seen.set(key, true);
    unique.push({ source, candidate });
  }

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO papers (
      interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);
  const existingCheck = db.prepare(`SELECT doi, title FROM papers WHERE interest_id = ?`);
  const existingRows = existingCheck.all(interestId) as { doi: string | null; title: string }[];
  const existingKeys = new Set(existingRows.map(r => r.doi ? `doi:${r.doi}` : `title:${normalizeTitle(r.title)}`));

  let papersFound = 0;
  const newPaperIds: number[] = [];
  for (const { source, candidate } of unique) {
    const key = candidate.doi ? `doi:${candidate.doi}` : `title:${normalizeTitle(candidate.title)}`;
    if (existingKeys.has(key)) continue;
    const info = insertStmt.run(
      interestId,
      source,
      candidate.external_id,
      candidate.doi ?? null,
      candidate.title,
      JSON.stringify(candidate.authors),
      candidate.abstract ?? null,
      candidate.published_at ?? null,
      candidate.pdf_url ?? null,
      candidate.landing_url ?? null
    );
    if (info.changes > 0) {
      papersFound++;
      const id = Number(info.lastInsertRowid);
      if (id > 0) newPaperIds.push(id);
      existingKeys.add(key);
    }
  }

  let pdfsExtracted = 0;
  let papersAnalyzed = 0;
  const runErrors: string[] = [];
  for (const paperId of newPaperIds) {
    const extraction = await extractPaperById(paperId, db);
    if (extraction.success) {
      pdfsExtracted++;
      const analysis = await analyzePaperById(paperId, db);
      if (analysis.kind === 'analyzed') {
        papersAnalyzed++;
      } else {
        runErrors.push(`analysis of paper ${paperId} failed: ${analysis.error}`);
      }
    } else {
      runErrors.push(`extraction of paper ${paperId} failed: ${extraction.error ?? 'unknown error'}`);
    }
  }

  const allFailed = enabledSources.length > 0 && warnings.length === enabledSources.length;
  const status: RunStatus = allFailed && papersFound === 0 ? 'failed' : 'completed';
  const errorSummary = runErrors.length > 0 ? runErrors.join('; ').slice(0, 1000) : (status === 'failed' ? warnings.map(w => `${w.source}: ${w.error}`).join('; ').slice(0, 1000) : null);

  finishRun(db, runId, {
    status,
    papers_found: papersFound,
    pdfs_extracted: pdfsExtracted,
    papers_analyzed: papersAnalyzed,
    error_summary: errorSummary,
  });

  return {
    success: !allFailed,
    counts: { papersFound, pdfsExtracted, papersAnalyzed },
    warnings,
    error: status === 'failed' ? errorSummary ?? 'All sources failed' : undefined,
  };
}

type PaperCandidateLike = {
  external_id: string;
  doi?: string | null;
  title: string;
  authors: string[];
  abstract?: string | null;
  published_at?: string | null;
  pdf_url?: string | null;
  landing_url?: string | null;
};

export { listPapers };
