import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { z } from 'zod';
import { getDb, createInterest, listInterests, deleteInterestWithRuns, listPapers, getInterestById, updateInterest, listIdeasForPaper, listAllIdeas, listRuns, getRunById, updateIdeaTriage, updatePaperTriage, type InterestUpdate } from '../db/index.js';
import { IdeaTriageSchema, PaperTriageSchema } from '../validation.js';
import { validateCronExpression } from '../cron-validation.js';
import { extractPaperById } from './extraction.js';
import { analyzePaperById } from './analysis.js';
import { startPipelineRun, getNextRunTime, DEFAULT_SOURCES } from './pipeline.js';
import { InterestScheduler } from './scheduler.js';
import { filterAndSortIdeas, filterAndSortPapers, PAPER_SOURCES, PROCESSING_STATUSES } from '../research-filters.js';
import { toPaperResponse } from './responses.js';
import { join } from 'node:path';
import { serve } from '@hono/node-server';

const app = new Hono();

const scheduler = new InterestScheduler({
  run: async (interestId: number) => {
    const started = startPipelineRun(getDb(), interestId, 'scheduled');
    if (started.kind === 'started') await started.done;
  },
});

function interestScheduleResponse(interest: { cron_expression: string | null; schedule_enabled: number | null }) {
  const enabled = Boolean(interest.schedule_enabled);
  const nextRunAt = enabled ? getNextRunTime(interest.cron_expression ?? '', new Date()) : null;
  return {
    cron_expression: interest.cron_expression,
    schedule_enabled: enabled,
    next_run_at: nextRunAt ? nextRunAt.toISOString() : null,
  };
}

function interestWithSchedule(interest: { id: number; name: string; query: string; created_at: string; sources_enabled?: string; cron_expression: string | null; schedule_enabled: number | null }) {
  return { ...interest, ...interestScheduleResponse(interest) };
}

const InterestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  query: z.string().trim().min(1, 'Query is required'),
  sources: z.object({
    arxiv: z.boolean().optional(),
    openalex: z.boolean().optional(),
    acl_anthology: z.boolean().optional(),
  }).optional(),
  cron_expression: z.string().optional(),
  schedule_enabled: z.boolean().optional(),
});

const queryBoolean = z.enum(['true', '1', 'false', '0']).transform(value => value === 'true' || value === '1');
const queryInterestId = z.string()
  .regex(/^[1-9]\d*$/, 'Invalid interestId')
  .transform(value => Number(value))
  .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER));

const PaperListQuerySchema = z.object({
  interestId: queryInterestId.optional(),
  keyword: z.string().trim().max(200).optional(),
  source: z.enum(PAPER_SOURCES).optional(),
  status: z.enum(PROCESSING_STATUSES).optional(),
  includeDismissed: queryBoolean.optional(),
});

const IdeaListQuerySchema = z.object({
  interestId: queryInterestId.optional(),
  keyword: z.string().trim().max(200).optional(),
  starredOnly: queryBoolean.optional(),
});

app.get('/api/health', (c) => {
  return c.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/api/interests', (c) => {
  const db = getDb();
  const interests = listInterests(db);
  return c.json(interests.map(interestWithSchedule));
});

app.post('/api/interests', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = InterestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ errors: parsed.error.flatten() }, 400);
  }
  const { sources, cron_expression, schedule_enabled, ...rest } = parsed.data;
  // An invalid cron expression is rejected even when the schedule is
  // disabled, so a bad saved expression can never be silently kept.
  if (cron_expression !== undefined) {
    const cronError = validateCronExpression(cron_expression);
    if (cronError) {
      return c.json({ error: cronError }, 400);
    }
  }
  if (schedule_enabled && !cron_expression?.trim()) {
    return c.json({ error: 'A cron expression is required when the schedule is enabled' }, 400);
  }
  const db = getDb();
  let sourcesEnabled: string | undefined;
  if (sources) {
    sourcesEnabled = JSON.stringify({ ...DEFAULT_SOURCES, ...sources });
  }
  const interest = createInterest(db, { ...rest, sources_enabled: sourcesEnabled });
  const updated = cron_expression !== undefined || schedule_enabled !== undefined
    ? updateInterest(db, interest.id, {
        ...(cron_expression !== undefined ? { cron_expression: cron_expression.trim() } : {}),
        ...(schedule_enabled !== undefined ? { schedule_enabled: schedule_enabled ? 1 : 0 } : {}),
      })
    : undefined;
  const row = updated ?? interest;
  scheduler.syncJob({ id: row.id, cron_expression: row.cron_expression, schedule_enabled: row.schedule_enabled });
  return c.json(interestWithSchedule(row), 201);
});

app.patch('/api/interests/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ error: 'Invalid id' }, 400);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = InterestSchema.partial().safeParse(body);
  if (!parsed.success) {
    return c.json({ errors: parsed.error.flatten() }, 400);
  }
  const { sources, cron_expression, schedule_enabled, ...rest } = parsed.data;
  const db = getDb();
  const current = getInterestById(db, id);
  if (!current) return c.json({ error: 'Not found' }, 404);

  if (cron_expression !== undefined) {
    const cronError = validateCronExpression(cron_expression);
    if (cronError) {
      return c.json({ error: cronError }, 400);
    }
  }
  if (schedule_enabled && !cron_expression?.trim() && !current.cron_expression) {
    return c.json({ error: 'A cron expression is required when the schedule is enabled' }, 400);
  }

  let sourcesEnabled: string | undefined;
  if (sources) {
    const currentSources = current.sources_enabled ? JSON.parse(current.sources_enabled) : { ...DEFAULT_SOURCES };
    sourcesEnabled = JSON.stringify({ ...currentSources, ...sources });
  }
  const patch: InterestUpdate = { ...rest, ...(sourcesEnabled ? { sources_enabled: sourcesEnabled } : {}) };
  if (cron_expression !== undefined) {
    patch.cron_expression = cron_expression.trim();
  }
  if (schedule_enabled !== undefined) {
    patch.schedule_enabled = schedule_enabled ? 1 : 0;
  }
  const updated = updateInterest(db, id, patch);
  if (!updated) return c.json({ error: 'Not found' }, 404);
  scheduler.syncJob(updated);
  return c.json(interestWithSchedule(updated));
});

app.delete('/api/interests/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ error: 'Invalid id' }, 400);
  }
  const db = getDb();
  const ok = deleteInterestWithRuns(db, id);
  if (!ok) {
    return c.json({ error: 'Not found' }, 404);
  }
  scheduler.removeJob(id);
  return c.body(null, 204);
});

app.get('/api/papers', (c) => {
  const parsed = PaperListQuerySchema.safeParse(c.req.query());
  if (!parsed.success) {
    return c.json({ error: 'Invalid paper filters', errors: parsed.error.flatten() }, 400);
  }
  const { interestId, keyword, source, status, includeDismissed = false } = parsed.data;
  const db = getDb();
  const papers = listPapers(db, { interestId, includeDismissed });
  const out = filterAndSortPapers(papers, { keyword, source, status, includeDismissed }).map(toPaperResponse);
  return c.json(out);
});

app.get('/api/papers/:id/ideas', (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ error: 'Invalid id' }, 400);
  }
  const db = getDb();
  const ideas = listIdeasForPaper(db, id);
  return c.json(ideas);
});

app.get('/api/ideas', (c) => {
  const parsed = IdeaListQuerySchema.safeParse(c.req.query());
  if (!parsed.success) {
    return c.json({ error: 'Invalid idea filters', errors: parsed.error.flatten() }, 400);
  }
  const { interestId, keyword, starredOnly = false } = parsed.data;
  const db = getDb();
  const ideas = listAllIdeas(db, { interestId });
  const out = filterAndSortIdeas(ideas, { keyword, starredOnly });
  return c.json(out);
});

app.get('/api/runs', (c) => {
  const interestIdParam = c.req.query('interestId');
  const interestId = interestIdParam ? Number(interestIdParam) : undefined;
  if (interestIdParam && Number.isNaN(interestId!)) {
    return c.json({ error: 'Invalid interestId' }, 400);
  }
  const db = getDb();
  return c.json(listRuns(db, interestId));
});

app.get('/api/runs/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid run id' }, 400);
  }
  const run = getRunById(getDb(), id);
  if (!run) return c.json({ error: 'Run not found' }, 404);
  return c.json(run);
});

app.post('/api/interests/:id/run', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ success: false, error: 'Invalid id' }, 400);
  }
  const db = getDb();
  const interest = getInterestById(db, id);
  if (!interest) {
    return c.json({ success: false, error: 'Interest not found' }, 404);
  }
  const started = startPipelineRun(db, id, 'manual');
  if (started.kind === 'conflict') {
    const activeRun = started.activeRun;
    return c.json(
      {
        success: false,
        error: activeRun
          ? `Run #${activeRun.id} is already running for this interest.`
          : 'A run is already active for this interest.',
        runId: activeRun?.id ?? null,
        activeRun,
      },
      409,
    );
  }
  return c.json(
    { success: true, runId: started.runId, interestId: id, status: 'running' },
    202,
  );
});

app.post('/api/papers/:id/extract', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ success: false, error: 'Invalid id' }, 400);
  }
  const result = await extractPaperById(id);
  const status = result.error === 'Paper not found' ? 404 : result.success ? 200 : 502;
  return c.json({ success: result.success, paperId: id, pageCount: result.pageCount ?? null, wordCount: result.wordCount ?? null, error: result.error ?? null }, status);
});

app.post('/api/papers/:id/analyze', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ success: false, error: 'Invalid id' }, 400);
  }
  const result = await analyzePaperById(id);
  const status = result.kind === 'failed' && result.error === 'Paper not found'
    ? 404
    : result.kind === 'analyzed' ? 200 : 502;
  return c.json({ success: result.kind === 'analyzed', paperId: id, ideaCount: result.kind === 'analyzed' ? result.ideaCount : null, error: result.kind === 'failed' ? result.error : null }, status);
});

app.patch('/api/ideas/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ error: 'Invalid id' }, 400);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = IdeaTriageSchema.partial().safeParse(body);
  if (!parsed.success) {
    return c.json({ errors: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  const updated = updateIdeaTriage(db, id, parsed.data);
  if (!updated) {
    return c.json({ error: 'Idea not found' }, 404);
  }
  return c.json({
    id: updated.id,
    paper_id: updated.paper_id,
    title: updated.title,
    gap_description: updated.gap_description,
    proposed_followup: updated.proposed_followup,
    evidence_page: updated.evidence_page ?? null,
    evidence_section: updated.evidence_section ?? null,
    evidence_quote: updated.evidence_quote ?? null,
    created_at: updated.created_at,
    starred: updated.starred ?? 0,
    note: updated.note ?? null,
  });
});

app.patch('/api/papers/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ error: 'Invalid id' }, 400);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = PaperTriageSchema.partial().safeParse(body);
  if (!parsed.success) {
    return c.json({ errors: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  const updated = updatePaperTriage(db, id, parsed.data);
  if (!updated) {
    return c.json({ error: 'Paper not found' }, 404);
  }
  return c.json(toPaperResponse(updated));
});

// Serve React build in production
const isProd = process.env.NODE_ENV === 'production';
if (isProd) {
  const staticRoot = join(process.cwd(), 'dist', 'client');
  app.use('/*', serveStatic({ root: staticRoot }));
  app.get('*', async (c) => {
    const indexPath = join(staticRoot, 'index.html');
    const fs = await import('node:fs/promises');
    try {
      const html = await fs.readFile(indexPath, 'utf-8');
      return c.text(html, 200, { 'Content-Type': 'text/html' });
    } catch {
      return c.text('Not found', 404);
    }
  });
}

const port = Number(process.env.PORT ?? 3000);
if (import.meta.main) {
  // Restore scheduled jobs from SQLite so schedules survive a server restart.
  const db = getDb();
  for (const interest of listInterests(db)) {
    if (interest.cron_expression && interest.schedule_enabled) {
      scheduler.syncJob(interest);
    }
  }
  scheduler.start();
  serve({
    fetch: app.fetch,
    port,
  });
  console.log(`Server listening on http://localhost:${port}`);
  const shutdown = () => {
    scheduler.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export { app };
