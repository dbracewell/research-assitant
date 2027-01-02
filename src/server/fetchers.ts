import { z } from 'zod';
import { normalizeDoi } from '../paper-identity.js';

export type PaperCandidate = {
  external_id: string;
  doi?: string | null;
  title: string;
  authors: string[];
  abstract?: string | null;
  published_at?: string | null;
  pdf_url?: string | null;
  landing_url?: string | null;
};

export interface PaperSourceFetcher {
  source: string;
  fetchPapers(query: string, maxResults: number, recencyMonths: number): Promise<PaperCandidate[]>;
}

export const MAX_PAPERS_PER_SOURCE = Number(process.env.MAX_PAPERS_PER_SOURCE ?? 5);

// Search results must stay current: a researcher planning new work cannot base
// it on 20-year-old papers. Sources therefore only return recent results,
// and the pipeline skips candidates older than this window (see pipeline.ts).
// 24 months covers journal backlogs and reprints while still excluding the
// ancient papers that relevance-sorted searches surface.
export const DEFAULT_RECENCY_MONTHS = 24;

/**
 * Parse the full publication dates emitted by the sources. A year or month
 * alone is not enough to make a recency decision, so it is treated as missing
 * and retained rather than silently dropping a paper.
 */
export function parsePublishedDate(publishedAt: string | null | undefined): Date | null {
  if (!publishedAt) return null;
  const trimmed = String(publishedAt).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[Tt ]\d)/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return null;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Retained for callers that only need a year; recency uses full dates. */
export function parsePublishedYear(publishedAt: string | null | undefined): number | null {
  const parsed = parsePublishedDate(publishedAt);
  if (parsed) return parsed.getUTCFullYear();
  const yearOnly = publishedAt?.trim().match(/^(\d{4})$/);
  if (!yearOnly) return null;
  const year = Number(yearOnly[1]);
  return Number.isInteger(year) && year > 0 ? year : null;
}

/**
 * The inclusive UTC cutoff for the established calendar-month window: the
 * first day of the month N months back. Full dates within that cutoff month
 * are retained; year-only comparisons are not used.
 */
export function recencyCutoff(recencyMonths: number, now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - recencyMonths, 1));
}

/**
 * Drop candidates whose full publication date falls before the exact cutoff.
 * Candidates without a parsable full date are kept: silently dropping papers
 * because a source omitted a field would make searches look empty.
 */
export function filterByRecency(candidates: PaperCandidate[], recencyMonths: number, now = new Date()): PaperCandidate[] {
  if (recencyMonths <= 0) return candidates;
  const cutoff = recencyCutoff(recencyMonths, now);
  return candidates.filter(candidate => {
    const published = parsePublishedDate(candidate.published_at);
    if (published === null) return true;
    return published >= cutoff;
  });
}

export class ArxivFetcher implements PaperSourceFetcher {
  source = 'arxiv';
  private baseUrl = process.env.ARXIV_API_URL ?? 'https://export.arxiv.org/api/query';
  private timeoutMs = Number(process.env.ARXIV_TIMEOUT_MS ?? 15000);

  async fetchPapers(query: string, maxResults: number, recencyMonths: number): Promise<PaperCandidate[]> {
    const now = new Date();
    // Zero disables the source-side date restriction as well as the pipeline
    // filter. Otherwise use the same inclusive full-date cutoff as filtering.
    const searchQuery = recencyMonths > 0
      ? `all:${query} AND submittedDate:[${formatArxivDate(recencyCutoff(recencyMonths, now))}0000 TO ${formatArxivDate(now)}2359]`
      : `all:${query}`;
    const params = new URLSearchParams();
    params.set('search_query', searchQuery);
    params.set('start', '0');
    params.set('max_results', String(maxResults));
    params.set('sortBy', 'submittedDate');
    params.set('sortOrder', 'descending');
    const url = `${this.baseUrl}?${params.toString()}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'ResearchAssistant/1.0 (+https://research-assistant.local)',
          'Accept': 'application/atom+xml',
        },
      });
      if (!res.ok) {
        throw new Error(`arXiv request failed with ${res.status}`);
      }
      const xml = await res.text();
      if (!xml.trim()) {
        throw new Error('arXiv returned an empty response');
      }
      if (!/<feed(?:\s|>)/i.test(xml) || !/<\/feed\s*>/i.test(xml)) {
        throw new Error('arXiv returned malformed XML');
      }
      const candidates = this.parseAtom(xml);
      if (/<entry(?:\s|>)/i.test(xml) && candidates.length === 0) {
        throw new Error('arXiv returned malformed entries');
      }
      return candidates;
    } finally {
      clearTimeout(timeout);
    }
  }

  parseAtom(xml: string): PaperCandidate[] {
    const entries = this.extractEntries(xml);
    const candidates: PaperCandidate[] = [];
    for (const entry of entries) {
      const idUrl = this.extractTag(entry, 'id');
      const arxivId = this.extractArxivId(idUrl);
      const title = this.extractTag(entry, 'title')?.trim() ?? '';
      // A malformed entry must not become a database row with an empty id or
      // title. Valid entries in the same feed are still useful.
      if (!arxivId || !title) continue;
      const published = this.extractTag(entry, 'published') ?? undefined;
      const summary = this.extractTag(entry, 'summary') ?? undefined;
      const authors = [...entry.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)].map(m => m[1].trim());
      const pdfLink = this.extractLinkHref(entry, 'application/pdf');
      const landingLink = this.extractLinkHref(entry, 'text/html') ?? idUrl;
      const pdfUrl = pdfLink ? this.normalizePdfUrl(pdfLink, arxivId) : `https://arxiv.org/pdf/${arxivId}.pdf`;
      const landingUrl = landingLink ? landingLink : `https://arxiv.org/abs/${arxivId}`;
      candidates.push({
        external_id: arxivId,
        title,
        authors,
        abstract: summary,
        published_at: published,
        pdf_url: pdfUrl,
        landing_url: landingUrl,
      });
    }
    return candidates;
  }

  private extractEntries(xml: string): string[] {
    const entries: string[] = [];
    const regex = /<entry>([\s\S]*?)<\/entry>/g;
    let match;
    while ((match = regex.exec(xml)) !== null) {
      entries.push(match[1]);
    }
    return entries;
  }

  private extractTag(entry: string, tag: string): string | null {
    const regex = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const m = entry.match(regex);
    return m ? m[1].trim() : null;
  }

  private extractLinkHref(entry: string, type: string): string | null {
    const regex = new RegExp(`<link[^>]*type="${type}"[^>]*href="([^"]+)"`, 'i');
    const m = entry.match(regex);
    if (m) return m[1];
    // fallback order-independent
    const regex2 = new RegExp(`<link[^>]*href="([^"]+)"[^>]*type="${type}"`, 'i');
    const m2 = entry.match(regex2);
    return m2 ? m2[1] : null;
  }

  private extractArxivId(idUrl: string | null): string {
    if (!idUrl) return '';
    // idUrl like http://arxiv.org/abs/2101.00001v1
    const match = idUrl.match(/\/abs\/([^/]+)/);
    if (match) {
      return match[1].replace(/v\d+$/, '');
    }
    return idUrl;
  }

  private normalizePdfUrl(link: string, arxivId: string): string {
    if (link.includes('arxiv.org/pdf')) return link;
    return `https://arxiv.org/pdf/${arxivId}.pdf`;
  }
}

function formatArxivDate(d: Date): string {
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

function openAlexFilters(recencyMonths: number, now = new Date()): string {
  const filters = ['open_access.is_oa:true'];
  if (recencyMonths > 0) {
    // OpenAlex rejects `publication_date:>=...` with a 400: it only knows the
    // strict < and > operators. from_publication_date is the inclusive bound.
    filters.push(`from_publication_date:${recencyCutoff(recencyMonths, now).toISOString().slice(0, 10)}`);
  }
  return filters.join(',');
}

// OpenAlex's source identifier for the ACL Anthology. Keeping this in the
// request is important: a general OpenAlex search also returns arXiv and
// publisher copies of papers from other venues.
export const ACL_ANTHOLOGY_SOURCE_ID = 'S4306402567';

function aclOpenAlexFilters(recencyMonths: number, now = new Date()): string {
  return `${openAlexFilters(recencyMonths, now)},primary_location.source.id:${ACL_ANTHOLOGY_SOURCE_ID}`;
}

/** Check an absolute HTTP(S) PDF URL, including URLs with query parameters. */
export function isPdfUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const path = url.pathname.toLowerCase();
  const hostname = url.hostname.toLowerCase();
  return path.endsWith('.pdf') || ((hostname === 'arxiv.org' || hostname === 'www.arxiv.org') && path.includes('/pdf/'));
}

export function abstractFromInvertedIndex(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const words: { text: string; position: number }[] = [];
  for (const [text, positions] of Object.entries(value)) {
    if (!text || !Array.isArray(positions)) continue;
    for (const position of positions) {
      if (typeof position === 'number' && Number.isInteger(position) && position >= 0) {
        words.push({ text, position });
      }
    }
  }
  if (words.length === 0) return null;
  words.sort((left, right) => left.position - right.position);
  return words.map(word => word.text).join(' ');
}

// OpenAlex responses are external data. Validate the envelope and each work
// at the boundary instead of allowing null/non-array values to crash a run.
const openAlexSourceSchema = z.object({
  id: z.string().nullable().optional(),
  display_name: z.string().nullable().optional(),
}).passthrough();

const openAlexLocationSchema = z.object({
  is_oa: z.boolean().nullable().optional(),
  landing_page_url: z.string().nullable().optional(),
  pdf_url: z.string().nullable().optional(),
  source: openAlexSourceSchema.nullable().optional(),
}).passthrough();

const openAlexWorkSchema = z.object({
  id: z.string().nullable().optional(),
  doi: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  publication_date: z.string().nullable().optional(),
  authorships: z.array(z.object({
    author: z.object({
      display_name: z.string().nullable().optional(),
    }).passthrough().nullable().optional(),
  }).passthrough().nullable()).nullable().optional(),
  open_access: z.object({
    is_oa: z.boolean().nullable().optional(),
    oa_url: z.string().nullable().optional(),
  }).passthrough().nullable().optional(),
  abstract_inverted_index: z.unknown().optional(),
  best_oa_location: openAlexLocationSchema.nullable().optional(),
  primary_location: openAlexLocationSchema.nullable().optional(),
  locations: z.array(openAlexLocationSchema.nullable()).nullable().optional(),
}).passthrough();

type OpenAlexWork = z.infer<typeof openAlexWorkSchema>;
type OpenAlexLocation = z.infer<typeof openAlexLocationSchema>;
type OpenAlexSource = z.infer<typeof openAlexSourceSchema>;

const openAlexResponseSchema = z.object({
  results: z.array(z.unknown()),
}).passthrough();

function parseOpenAlexResponse(body: string, source: string): unknown[] {
  if (!body.trim()) throw new Error(`${source} returned an empty response`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error(`${source} returned malformed JSON`);
  }
  const parsed = openAlexResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`${source} returned a malformed payload; expected a results array`);
  }
  return parsed.data.results;
}

function openAlexExternalId(id: string | null | undefined): string | null {
  if (!id) return null;
  const parts = id.split('/').filter(Boolean);
  const externalId = parts[parts.length - 1]?.trim();
  return externalId || null;
}

function openAlexAuthors(work: OpenAlexWork): string[] {
  const authors: string[] = [];
  for (const authorship of work.authorships ?? []) {
    const name = authorship?.author?.display_name;
    if (typeof name === 'string' && name.trim()) authors.push(name.trim());
  }
  return authors;
}

function openAlexPdfUrl(work: OpenAlexWork): string | null {
  const oaUrl = work.open_access?.oa_url;
  if (isPdfUrl(oaUrl)) return oaUrl;

  // oa_url often points to a landing page. OpenAlex exposes the actual PDF on
  // best_oa_location and on any of the work's locations instead.
  const locations: (OpenAlexLocation | null | undefined)[] = [
    work.best_oa_location,
    ...(work.locations ?? []),
    work.primary_location,
  ];
  for (const location of locations) {
    if (!location || location.is_oa === false) continue;
    if (isPdfUrl(location.pdf_url)) return location.pdf_url;
    // Some records only expose a direct PDF as the landing page URL.
    if (isPdfUrl(location.landing_page_url)) return location.landing_page_url;
  }
  return null;
}

function openAlexLandingUrl(work: OpenAlexWork): string | null {
  const locations: (OpenAlexLocation | null | undefined)[] = [
    work.primary_location,
    work.best_oa_location,
    ...(work.locations ?? []),
  ];
  for (const location of locations) {
    const landing = location?.landing_page_url?.trim();
    if (landing) return landing;
  }
  return null;
}

function normalizeAclAnthologyId(value: string): string | null {
  const id = value.trim().replace(/\.pdf$/i, '').replace(/\/+$/, '');
  // Modern IDs look like 2020.acl-main.1; older anthology IDs look like
  // P19-1001. Other paths (events, venues, people, ...) are not paper IDs.
  if (/^\d{4}\.[a-z0-9]+(?:-[a-z0-9]+)*\.\d+$/i.test(id)) return id.toLowerCase();
  if (/^[A-Z]\d{2}-\d{4}$/i.test(id)) return id.toUpperCase();
  return null;
}

function aclIdFromUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim();
  let url: URL;
  try {
    url = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
  } catch {
    return null;
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname !== 'aclanthology.org' && hostname !== 'www.aclanthology.org') return null;
  const segment = url.pathname.split('/').filter(Boolean)[0];
  return segment ? normalizeAclAnthologyId(segment) : null;
}

function aclIdFromDoi(value: string | null | undefined): string | null {
  const doi = normalizeDoi(value);
  const match = doi?.match(/^10\.18653\/v1\/(.+)$/);
  if (!match) return null;
  try {
    return normalizeAclAnthologyId(decodeURIComponent(match[1]));
  } catch {
    return null;
  }
}

function isAclSource(source: OpenAlexSource | null | undefined): boolean {
  const id = source?.id?.split('/').filter(Boolean).pop()?.toUpperCase();
  const name = source?.display_name?.trim().toLowerCase();
  return id === ACL_ANTHOLOGY_SOURCE_ID || name === 'acl anthology';
}

export class OpenAlexFetcher implements PaperSourceFetcher {
  source = 'openalex';
  private baseUrl = process.env.OPENALEX_API_URL ?? 'https://api.openalex.org/works';
  private timeoutMs = Number(process.env.OPENALEX_TIMEOUT_MS ?? 15000);
  private mailto = process.env.OPENALEX_MAILTO ?? '';

  async fetchPapers(query: string, maxResults: number, recencyMonths: number): Promise<PaperCandidate[]> {
    const params = new URLSearchParams();
    params.set('search', query);
    params.set('filter', openAlexFilters(recencyMonths));
    params.set('per_page', String(maxResults));
    params.set('mailto', this.mailto);
    // Optional polite pool param
    const url = `${this.baseUrl}?${params.toString()}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'ResearchAssistant/1.0 (+https://research-assistant.local)',
          'Accept': 'application/json',
        },
      });
      if (!res.ok) {
        throw new Error(`OpenAlex request failed with ${res.status}`);
      }
      const body = await res.text();
      return this.mapWorks(parseOpenAlexResponse(body, 'OpenAlex'));
    } finally {
      clearTimeout(timeout);
    }
  }

  mapWorks(works: unknown): PaperCandidate[] {
    if (!Array.isArray(works)) throw new Error('OpenAlex works payload must be an array');
    const candidates: PaperCandidate[] = [];
    let malformedRecords = 0;
    for (const value of works) {
      const parsed = openAlexWorkSchema.safeParse(value);
      if (!parsed.success) {
        malformedRecords++;
        continue;
      }
      const work = parsed.data;
      if (work.open_access?.is_oa !== true) continue;
      const title = work.title?.trim();
      const externalId = openAlexExternalId(work.id);
      // Do not persist incomplete records just to make a source look full.
      if (!title || !externalId) {
        malformedRecords++;
        continue;
      }
      const pdfUrl = openAlexPdfUrl(work);
      if (!pdfUrl) continue;
      candidates.push({
        external_id: externalId,
        doi: normalizeDoi(work.doi),
        title,
        authors: openAlexAuthors(work),
        abstract: abstractFromInvertedIndex(work.abstract_inverted_index),
        published_at: work.publication_date ?? null,
        pdf_url: pdfUrl,
        landing_url: openAlexLandingUrl(work),
      });
    }
    if (works.length > 0 && candidates.length === 0 && malformedRecords > 0) {
      throw new Error('OpenAlex returned malformed work records');
    }
    return candidates;
  }
}

export class AclAnthologyFetcher implements PaperSourceFetcher {
  source = 'acl_anthology';
  private baseUrl = process.env.ACL_ANTHOLOGY_API_URL ?? process.env.ACL_API_URL ?? process.env.OPENALEX_API_URL ?? 'https://api.openalex.org/works';
  private timeoutMs = Number(process.env.ACL_TIMEOUT_MS ?? 15000);
  private mailto = process.env.OPENALEX_MAILTO ?? '';

  async fetchPapers(query: string, maxResults: number, recencyMonths: number): Promise<PaperCandidate[]> {
    const params = new URLSearchParams();
    params.set('search', query);
    params.set('filter', aclOpenAlexFilters(recencyMonths));
    params.set('per_page', String(maxResults));
    params.set('mailto', this.mailto);
    const url = `${this.baseUrl}?${params.toString()}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'ResearchAssistant/1.0 (+https://research-assistant.local)',
          'Accept': 'application/json',
        },
      });
      if (!res.ok) {
        throw new Error(`ACL Anthology (OpenAlex) request failed with ${res.status}`);
      }
      const body = await res.text();
      return this.mapWorks(parseOpenAlexResponse(body, 'ACL Anthology'));
    } finally {
      clearTimeout(timeout);
    }
  }

  mapWorks(works: unknown): PaperCandidate[] {
    if (!Array.isArray(works)) throw new Error('ACL Anthology works payload must be an array');
    const candidates: PaperCandidate[] = [];
    let malformedRecords = 0;
    for (const value of works) {
      const parsed = openAlexWorkSchema.safeParse(value);
      if (!parsed.success) {
        malformedRecords++;
        continue;
      }
      const work = parsed.data;
      const title = work.title?.trim();
      if (!title) {
        malformedRecords++;
        continue;
      }

      const locations: (OpenAlexLocation | null | undefined)[] = [
        work.primary_location,
        work.best_oa_location,
        ...(work.locations ?? []),
      ];
      let anthologyId: string | null = null;
      for (const location of locations) {
        const locationId = aclIdFromUrl(location?.landing_page_url) ?? aclIdFromUrl(location?.pdf_url);
        if (locationId) {
          anthologyId = locationId;
          break;
        }
      }
      const doiId = aclIdFromDoi(work.doi);
      anthologyId ??= doiId;
      // The request is source-filtered, but fixtures and cached OpenAlex data
      // can contain other venues. Require positive ACL evidence as well.
      const hasAclSource = locations.some(location => isAclSource(location?.source));
      if (!anthologyId) {
        if (hasAclSource) malformedRecords++;
        continue;
      }

      candidates.push({
        external_id: anthologyId,
        doi: normalizeDoi(work.doi),
        title,
        authors: openAlexAuthors(work),
        abstract: abstractFromInvertedIndex(work.abstract_inverted_index),
        published_at: work.publication_date ?? null,
        pdf_url: `https://aclanthology.org/${anthologyId}.pdf`,
        landing_url: `https://aclanthology.org/${anthologyId}/`,
      });
    }
    if (works.length > 0 && candidates.length === 0 && malformedRecords > 0) {
      throw new Error('ACL Anthology returned malformed work records');
    }
    return candidates;
  }
}

/**
 * The publication years inside the recency window, oldest first, for
 * OpenAlex's comma-list `publication_year` filter. A month is included when its
 * first day is at or after the cutoff (N months back); the current month is
 * always included even though the cutoff may sit a few days into it.
 */
export function recentYears(recencyMonths: number, now = new Date()): number[] {
  if (recencyMonths <= 0) return [];
  const years: number[] = [];
  // Walk month-firsts from the cutoff month (N months back) forward to the
  // current month, oldest first.
  for (let offset = recencyMonths; offset >= 0; offset--) {
    const year = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1)).getUTCFullYear();
    if (years[years.length - 1] !== year) years.push(year);
  }
  return years;
}
