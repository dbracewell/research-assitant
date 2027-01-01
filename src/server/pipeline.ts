import { Cron } from 'croner';
import type Database from 'better-sqlite3';
import { ArxivFetcher, OpenAlexFetcher, AclAnthologyFetcher, MAX_PAPERS_PER_SOURCE, DEFAULT_RECENCY_MONTHS, filterByRecency, type PaperCandidate, type PaperSourceFetcher } from './fetchers.js';
import { extractPaperById } from './extraction.js';
import { analyzePaperById } from './analysis.js';
import { getInterestById, listPapers, createRun, finishRun, upsertPaper, type RunStatus } from '../db/index.js';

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
  const allCandidates: { source: string; candidate: PaperCandidate }[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled') {
      for (const cand of filterByRecency(r.candidates, RECENCY_MONTHS)) {
        allCandidates.push({ source: r.source, candidate: cand });
      }
    } else {
      warnings.push({ source: r.source, error: r.reason });
    }
  }

  // Upsert every candidate. The database matches both normalized DOI and
  // normalized title, so candidates within this run and rows from earlier
  // runs share the same identity and metadata-merging behavior.
  let papersFound = 0;
  const newPaperIds: number[] = [];
  for (const { source, candidate } of allCandidates) {
    const result = upsertPaper(db, {
      interest_id: interestId,
      source,
      external_id: candidate.external_id,
      doi: candidate.doi,
      title: candidate.title,
      authors_json: JSON.stringify(candidate.authors),
      abstract: candidate.abstract,
      published_at: candidate.published_at,
      pdf_url: candidate.pdf_url,
      landing_url: candidate.landing_url,
    });
    if (result.created) {
      papersFound++;
      newPaperIds.push(result.paper.id);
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

export { listPapers };
