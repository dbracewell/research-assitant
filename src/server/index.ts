import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { z } from 'zod';
import { getDb, createInterest, listInterests, deleteInterest } from '../db/index.js';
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
