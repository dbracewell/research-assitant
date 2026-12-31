import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { z } from 'zod';
import { getDb, createInterest, listInterests, deleteInterest, listPapers, createPaper, getInterestById, listIdeasForPaper, listAllIdeas } from '../db/index.js';
import { ArxivFetcher, MAX_PAPERS_PER_SOURCE } from './fetchers.js';
import { extractPaperById } from './extraction.js';
import { analyzePaperById } from './analysis.js';
import { join } from 'node:path';
import { serve } from '@hono/node-server';

const app = new Hono();

const InterestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  query: z.string().trim().min(1, 'Query is required'),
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
  const interest = createInterest(db, parsed.data);
  return c.json(interest, 201);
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
  try {
    const fetcher = new ArxivFetcher();
    const candidates = await fetcher.fetchPapers(interest.query, MAX_PAPERS_PER_SOURCE);
    let storedCount = 0;
    const insertStmt = db.prepare(`
      INSERT OR IGNORE INTO papers (
        interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `);
    for (const cand of candidates) {
      const info = insertStmt.run(
        id,
        fetcher.source,
        cand.external_id,
        cand.doi ?? null,
        cand.title,
        JSON.stringify(cand.authors),
        cand.abstract ?? null,
        cand.published_at ?? null,
        cand.pdf_url ?? null,
        cand.landing_url ?? null
      );
      if (info.changes > 0) storedCount++;
    }
    return c.json({ success: true, interestId: id, fetched: candidates.length, stored: storedCount });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return c.json({ success: false, error: message, interestId: id });
  }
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
