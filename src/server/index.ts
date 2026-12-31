import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { z } from 'zod';
import { getDb, createInterest, listInterests, deleteInterest, listPapers, createPaper, getInterestById, updateInterest, listIdeasForPaper, listAllIdeas } from '../db/index.js';
import { ArxivFetcher, OpenAlexFetcher, AclAnthologyFetcher, MAX_PAPERS_PER_SOURCE } from './fetchers.js';
import { extractPaperById } from './extraction.js';
import { analyzePaperById } from './analysis.js';
import { join } from 'node:path';
import { serve } from '@hono/node-server';

const app = new Hono();

const InterestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  query: z.string().trim().min(1, 'Query is required'),
  sources: z.object({
    arxiv: z.boolean().optional(),
    openalex: z.boolean().optional(),
    acl_anthology: z.boolean().optional(),
  }).optional(),
});

app.get('/api/health', (c) => {
  return c.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/api/interests', (c) => {
  const db = getDb();
  const interests = listInterests(db);
  return c.json(interests);
});

app.post('/api/interests', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = InterestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ errors: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  const { sources, ...rest } = parsed.data;
  let sourcesEnabled: string | undefined;
  if (sources) {
    const defaultSources = { arxiv: true, openalex: true, acl_anthology: true };
    const merged = { ...defaultSources, ...sources };
    sourcesEnabled = JSON.stringify(merged);
  }
  const interest = createInterest(db, { ...rest, sources_enabled: sourcesEnabled });
  return c.json(interest, 201);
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
  const db = getDb();
  const { sources, ...rest } = parsed.data;
  let sourcesEnabled: string | undefined;
  if (sources) {
    const current = getInterestById(db, id);
    if (!current) return c.json({ error: 'Not found' }, 404);
    const currentSources = current.sources_enabled ? JSON.parse(current.sources_enabled) : { arxiv: true, openalex: true, acl_anthology: true };
    const merged = { ...currentSources, ...sources };
    sourcesEnabled = JSON.stringify(merged);
  }
  const updated = updateInterest(db, id, { ...rest, sources_enabled: sourcesEnabled });
  if (!updated) return c.json({ error: 'Not found' }, 404);
  return c.json(updated);
});

app.delete('/api/interests/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ error: 'Invalid id' }, 400);
  }
  const db = getDb();
  const ok = deleteInterest(db, id);
  if (!ok) {
    return c.json({ error: 'Not found' }, 404);
  }
  return c.body(null, 204);
});

app.get('/api/papers', (c) => {
  const interestIdParam = c.req.query('interestId');
  const interestId = interestIdParam ? Number(interestIdParam) : undefined;
  if (interestIdParam && Number.isNaN(interestId!)) {
    return c.json({ error: 'Invalid interestId' }, 400);
  }
  const db = getDb();
  const papers = listPapers(db, interestId);
  const out = papers.map(p => ({
    id: p.id,
    interest_id: p.interest_id,
    source: p.source,
    external_id: p.external_id,
    title: p.title,
    authors: JSON.parse(p.authors_json),
    published_at: p.published_at,
    pdf_url: p.pdf_url,
    landing_url: p.landing_url,
    created_at: p.created_at,
    extraction_status: p.extraction_status ?? null,
    page_count: p.page_count ?? null,
    word_count: p.word_count ?? null,
    extracted_text: p.extracted_text ?? null,
    extraction_error: p.extraction_error ?? null,
    analysis_status: p.analysis_status ?? null,
    summary: p.summary ?? null,
    analysis_error: p.analysis_error ?? null,
  }));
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
  const db = getDb();
  const ideas = listAllIdeas(db);
  return c.json(ideas);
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
  const sourcesEnabledRaw = interest.sources_enabled ?? '{"arxiv":true,"openalex":true,"acl_anthology":true}';
  let sourcesEnabled: { arxiv?: boolean; openalex?: boolean; acl_anthology?: boolean };
  try {
    sourcesEnabled = JSON.parse(sourcesEnabledRaw);
  } catch {
    sourcesEnabled = { arxiv: true, openalex: true, acl_anthology: true };
  }
  const enabledSources = Object.entries(sourcesEnabled)
    .filter(([, v]) => v)
    .map(([k]) => k as string);

  const fetcherMap: Record<string, new () => { source: string; fetchPapers(query: string, maxResults: number): Promise<any[]> }> = {
    arxiv: ArxivFetcher,
    openalex: OpenAlexFetcher,
    acl_anthology: AclAnthologyFetcher,
  };

  const fetchPromises = enabledSources.map(sourceKey => {
    const FetcherClass = fetcherMap[sourceKey];
    if (!FetcherClass) {
      return Promise.resolve({ source: sourceKey, status: 'rejected' as const, reason: 'Unknown source' });
    }
    const fetcher = new FetcherClass();
    return fetcher.fetchPapers(interest.query, MAX_PAPERS_PER_SOURCE)
      .then(candidates => ({ source: sourceKey, status: 'fulfilled' as const, candidates }))
      .catch(err => ({ source: sourceKey, status: 'rejected' as const, reason: err instanceof Error ? err.message : 'Unknown error' }));
  });

  const results = await Promise.all(fetchPromises);

  const fetchedCounts: Record<string, number> = {};
  const warnings: { source: string; error: string }[] = [];
  const allCandidates: { source: string; candidate: any }[] = [];

  for (const r of results) {
    if (r.status === 'fulfilled') {
      fetchedCounts[r.source] = r.candidates.length;
      for (const cand of r.candidates) {
        allCandidates.push({ source: r.source, candidate: cand });
      }
    } else {
      fetchedCounts[r.source] = 0;
      warnings.push({ source: r.source, error: r.reason });
    }
  }

  // Deduplicate by DOI or normalized title
  const normalizeTitle = (t: string) => t.toLowerCase().trim().replace(/\s+/g, ' ');
  const seen = new Map<string, boolean>();
  const unique: { source: string; candidate: any }[] = [];
  for (const { source, candidate } of allCandidates) {
    const key = candidate.doi ? `doi:${candidate.doi}` : `title:${normalizeTitle(candidate.title)}`;
    if (seen.has(key)) continue;
    seen.set(key, true);
    unique.push({ source, candidate });
  }

  let storedCount = 0;
  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO papers (
      interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);

  // Also check existing papers to avoid cross-source duplicates already in DB
  const existingCheck = db.prepare(`SELECT doi, title FROM papers WHERE interest_id = ?`);
  const existingRows = existingCheck.all(id) as { doi: string | null; title: string }[];
  const existingKeys = new Set(existingRows.map(r => r.doi ? `doi:${r.doi}` : `title:${normalizeTitle(r.title)}`));
  const finalUnique: { source: string; candidate: any }[] = [];
  for (const item of unique) {
    const key = item.candidate.doi ? `doi:${item.candidate.doi}` : `title:${normalizeTitle(item.candidate.title)}`;
    if (existingKeys.has(key)) continue;
    finalUnique.push(item);
    existingKeys.add(key);
  }

  for (const { source, candidate } of finalUnique) {
    const info = insertStmt.run(
      id,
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
    if (info.changes > 0) storedCount++;
  }

  const success = warnings.length < enabledSources.length; // at least one succeeded
  return c.json({
    success,
    interestId: id,
    fetched: fetchedCounts,
    stored: storedCount,
    warnings,
  });
});

app.post('/api/papers/:id/extract', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ success: false, error: 'Invalid id' }, 400);
  }
  const result = await extractPaperById(id);
  return c.json({ success: result.success, paperId: id, pageCount: result.pageCount ?? null, wordCount: result.wordCount ?? null, error: result.error ?? null });
});

app.post('/api/papers/:id/analyze', async (c) => {
  const id = Number(c.req.param('id'));
  if (Number.isNaN(id)) {
    return c.json({ success: false, error: 'Invalid id' }, 400);
  }
  const result = await analyzePaperById(id);
  return c.json({ success: result.kind === 'analyzed', paperId: id, ideaCount: result.kind === 'analyzed' ? result.ideaCount : null, error: result.kind === 'failed' ? result.error : null });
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
  serve({
    fetch: app.fetch,
    port,
  });
  console.log(`Server listening on http://localhost:${port}`);
}

export { app };
