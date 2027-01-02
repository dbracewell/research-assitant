import { Cron } from 'croner';
import type Database from 'better-sqlite3';
import { ArxivFetcher, OpenAlexFetcher, AclAnthologyFetcher, MAX_PAPERS_PER_SOURCE, DEFAULT_RECENCY_MONTHS, filterByRecency, type PaperCandidate, type PaperSourceFetcher } from './fetchers.js';
import { extractPaperById } from './extraction.js';
import { analyzePaperById } from './analysis.js';
import {
  getInterestById,
  listPapers,
  createRun,
  finishRun,
  updateRunProgress,
  upsertPaper,
  getActiveRunForInterest,
  type Run,
  type RunStatus,
  type RunTrigger,
  type RunWarning,
} from '../db/index.js';
import { runWithLock } from './scheduler.js';

export { validateCronExpression } from '../cron-validation.js';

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
  warnings: RunWarning[];
  error?: string;
};

export type PipelineStart =
  | { kind: 'started'; runId: number; done: Promise<PipelineResult> }
  | { kind: 'conflict'; activeRun: Run | null };

export class RunConflictError extends Error {
  readonly activeRun: Run | null;

  constructor(activeRun: Run | null) {
    super(activeRun
      ? `Run #${activeRun.id} is already running for this interest.`
      : 'A run is already active for this interest.');
    this.name = 'RunConflictError';
    this.activeRun = activeRun;
  }
}

export function getNextRunTime(expr: string, from?: Date): Date | null {
  try {
    return new Cron(expr.trim()).nextRun(from ?? undefined);
  } catch {
    return null;
  }
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message ? cause.message : 'Unknown error';
}

/**
 * Start a run without waiting for source, PDF, or LLM work. The callback passed
 * to runWithLock runs synchronously through createRun, so runId is available
 * when this function returns. A duplicate invocation gets the existing run.
 */
export function startPipelineRun(
  db: Database.Database,
  interestId: number,
  trigger: RunTrigger,
): PipelineStart {
  let runId: number | undefined;
  let result: PipelineResult | undefined;

  const locked = runWithLock(`interest:${interestId}`, async () => {
    // The database check also covers a run row left by another caller. The
    // in-memory lock is the fast path for manual/scheduled overlap.
    if (getActiveRunForInterest(db, interestId)) return;
    runId = createRun(db, { interest_id: interestId, trigger });
    result = await executePipelineRun(db, runId, interestId);
  });

  if (runId === undefined) {
    // A duplicate lock acquisition resolves without executing its callback.
    // Observe any unexpected rejection rather than leaving an unhandled one.
    void locked.catch(() => undefined);
    return { kind: 'conflict', activeRun: getActiveRunForInterest(db, interestId) ?? null };
  }

  const startedRunId = runId;
  const done = (async (): Promise<PipelineResult> => {
    try {
      await locked;
      if (result) return result;
      const error = 'Run ended without a result';
      finishRun(db, startedRunId, {
        status: 'failed',
        papers_found: 0,
        pdfs_extracted: 0,
        papers_analyzed: 0,
        error_summary: error,
        warnings: [],
      });
      return { success: false, counts: { papersFound: 0, pdfsExtracted: 0, papersAnalyzed: 0 }, warnings: [], error };
    } catch (cause) {
      const error = errorText(cause);
      const counts = result?.counts ?? { papersFound: 0, pdfsExtracted: 0, papersAnalyzed: 0 };
      try {
        finishRun(db, startedRunId, {
          status: 'failed',
          papers_found: counts.papersFound,
          pdfs_extracted: counts.pdfsExtracted,
          papers_analyzed: counts.papersAnalyzed,
          error_summary: error,
          warnings: result?.warnings ?? [],
        });
      } catch {
        // The original failure is still returned to the scheduled caller; the
        // database may itself be unavailable during shutdown.
      }
      return { success: false, counts, warnings: result?.warnings ?? [], error };
    }
  })();

  return { kind: 'started', runId: startedRunId, done };
}

/**
 * Compatibility wrapper for callers that want to await a complete run. Web
 * requests use startPipelineRun directly so they can return the run ID at once.
 */
export async function runPipelineForInterest(
  db: Database.Database,
  interestId: number,
  trigger: RunTrigger,
): Promise<PipelineResult> {
  const started = startPipelineRun(db, interestId, trigger);
  if (started.kind === 'conflict') throw new RunConflictError(started.activeRun);
  return started.done;
}

async function executePipelineRun(
  db: Database.Database,
  runId: number,
  interestId: number,
): Promise<PipelineResult> {
  const counts: RunCounts = { papersFound: 0, pdfsExtracted: 0, papersAnalyzed: 0 };
  const warnings: RunWarning[] = [];
  const runErrors: string[] = [];

  const currentErrorSummary = (): string | null => {
    const message = runErrors.join('; ');
    return message ? message.slice(0, 1000) : null;
  };

  const reportProgress = (): void => {
    updateRunProgress(db, runId, {
      ...counts,
      warnings,
      errorSummary: currentErrorSummary(),
    });
  };

  const finish = (status: Exclude<RunStatus, 'running'>): PipelineResult => {
    const processingError = currentErrorSummary();
    const sourceError = status === 'failed' && runErrors.length === 0
      ? warnings.map(warning => `${warning.source}: ${warning.error}`).join('; ')
      : '';
    const errorSummary = (processingError || sourceError || null)?.slice(0, 1000) ?? null;
    finishRun(db, runId, {
      status,
      papers_found: counts.papersFound,
      pdfs_extracted: counts.pdfsExtracted,
      papers_analyzed: counts.papersAnalyzed,
      error_summary: errorSummary,
      warnings,
    });
    return {
      success: status === 'completed',
      counts: { ...counts },
      warnings,
      ...(status === 'failed' ? { error: errorSummary ?? 'Run failed' } : {}),
    };
  };

  try {
    const interest = getInterestById(db, interestId);
    if (!interest) {
      runErrors.push('Interest not found');
      return finish('failed');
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
      .filter(([, enabled]) => enabled)
      .map(([source]) => source);

    const fetchPromises = enabledSources.map(sourceKey => {
      const FetcherClass = FETCHER_CLASSES[sourceKey];
      if (!FetcherClass) {
        return Promise.resolve({ source: sourceKey, status: 'rejected' as const, reason: 'Unknown source' });
      }
      const fetcher = new FetcherClass();
      return fetcher.fetchPapers(interest.query, MAX_PAPERS_PER_SOURCE, RECENCY_MONTHS)
        .then(candidates => ({ source: sourceKey, status: 'fulfilled' as const, candidates }))
        .catch((cause: unknown) => ({
          source: sourceKey,
          status: 'rejected' as const,
          reason: errorText(cause),
        }));
    });

    const results = await Promise.all(fetchPromises);
    const allCandidates: { source: string; candidate: PaperCandidate }[] = [];
    for (const result of results) {
      if (result.status === 'fulfilled') {
        for (const candidate of filterByRecency(result.candidates, RECENCY_MONTHS)) {
          allCandidates.push({ source: result.source, candidate });
        }
      } else {
        warnings.push({ source: result.source, error: result.reason });
      }
    }
    reportProgress();

    // Upsert every candidate. The database matches both normalized DOI and
    // normalized title, so candidates within this run and rows from earlier
    // runs share the same identity and metadata-merging behavior.
    const newPaperIds: number[] = [];
    for (const { source, candidate } of allCandidates) {
      const saved = upsertPaper(db, {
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
      if (saved.created) newPaperIds.push(saved.paper.id);
    }
    counts.papersFound = newPaperIds.length;
    reportProgress();

    for (const paperId of newPaperIds) {
      const extraction = await extractPaperById(paperId, db);
      if (!extraction.success) {
        runErrors.push(`extraction of paper ${paperId} failed: ${extraction.error ?? 'unknown error'}`);
        reportProgress();
        continue;
      }

      counts.pdfsExtracted++;
      reportProgress();
      const analysis = await analyzePaperById(paperId, db);
      if (analysis.kind === 'analyzed') {
        counts.papersAnalyzed++;
      } else {
        runErrors.push(`analysis of paper ${paperId} failed: ${analysis.error}`);
      }
      reportProgress();
    }

    const allFailed = enabledSources.length > 0 && warnings.length === enabledSources.length;
    return finish(allFailed || runErrors.length > 0 ? 'failed' : 'completed');
  } catch (cause) {
    runErrors.push(`Run failed: ${errorText(cause)}`);
    return finish('failed');
  }
}

export { listPapers };
