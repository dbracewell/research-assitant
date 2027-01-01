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
      return this.parseAtom(xml);
    } finally {
      clearTimeout(timeout);
    }
  }

  parseAtom(xml: string): PaperCandidate[] {
    const entries = this.extractEntries(xml);
    return entries.map(entry => {
      const idUrl = this.extractTag(entry, 'id');
      const arxivId = this.extractArxivId(idUrl);
      const title = this.extractTag(entry, 'title')?.trim() ?? '';
      const published = this.extractTag(entry, 'published') ?? undefined;
      const summary = this.extractTag(entry, 'summary') ?? undefined;
      const authors = [...entry.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)].map(m => m[1].trim());
      const pdfLink = this.extractLinkHref(entry, 'application/pdf');
      const landingLink = this.extractLinkHref(entry, 'text/html') ?? idUrl;
      const pdfUrl = pdfLink ? this.normalizePdfUrl(pdfLink, arxivId) : `https://arxiv.org/pdf/${arxivId}.pdf`;
      const landingUrl = landingLink ? landingLink : `https://arxiv.org/abs/${arxivId}`;
      return {
        external_id: arxivId,
        title,
        authors,
        abstract: summary,
        published_at: published,
        pdf_url: pdfUrl,
        landing_url: landingUrl,
      };
    });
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
    const match = idUrl.match(/\/abs\/([^\/]+)/);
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
    filters.push(`publication_date:>=${recencyCutoff(recencyMonths, now).toISOString().slice(0, 10)}`);
  }
  return filters.join(',');
}

/** Check a URL without rejecting valid PDF URLs that have query parameters. */
export function isPdfUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  const url = value.trim();
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/, 1)[0];
  }
  const lower = path.toLowerCase();
  return lower.endsWith('.pdf') || url.toLowerCase().includes('arxiv.org/pdf/');
}

function abstractFromInvertedIndex(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const words: { text: string; position: number }[] = [];
  for (const [text, positions] of Object.entries(value)) {
    if (!Array.isArray(positions)) continue;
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
      const json = await res.json();
      const works = json.results ?? [];
      return this.mapWorks(works);
    } finally {
      clearTimeout(timeout);
    }
  }

  mapWorks(works: any[]): PaperCandidate[] {
    const candidates: PaperCandidate[] = [];
    for (const w of works) {
      const oa = w.open_access;
      if (!oa?.is_oa) continue;
      // Prefer an actual PDF over a landing page, including when OpenAlex
      // exposes the PDF on its best/primary location instead of oa_url.
      const oaUrl = oa.oa_url;
      const alternatePdf = w.best_oa_location?.pdf_url ?? w.primary_location?.pdf_url;
      const pdfUrl = isPdfUrl(oaUrl) ? oaUrl : isPdfUrl(alternatePdf) ? alternatePdf : null;
      if (!pdfUrl) continue;
      const authors = (w.authorships ?? []).map((a: any) => a.author?.display_name).filter(Boolean);
      const external_id = w.id?.split('/').pop() ?? w.id ?? '';
      const candidate: PaperCandidate = {
        external_id,
        doi: normalizeDoi(w.doi),
        title: w.title ?? '',
        authors,
        abstract: abstractFromInvertedIndex(w.abstract_inverted_index),
        published_at: w.publication_date ?? null,
        pdf_url: pdfUrl,
        landing_url: w.primary_location?.landing_page_url ?? null,
      };
      candidates.push(candidate);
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
    params.set('filter', openAlexFilters(recencyMonths));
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
      const json = await res.json();
      const works = json.results ?? [];
      return this.mapWorks(works);
    } finally {
      clearTimeout(timeout);
    }
  }

  mapWorks(works: any[]): PaperCandidate[] {
    const candidates: PaperCandidate[] = [];
    for (const w of works) {
      const landing = w.primary_location?.landing_page_url ?? '';
      if (!landing.includes('aclanthology.org')) continue;
      // Extract anthology id
      const match = landing.match(/aclanthology\.org\/([^\/?#]+)/);
      if (!match) continue;
      const anthologyId = match[1];
      const pdfUrl = `https://aclanthology.org/${anthologyId}.pdf`;
      const authors = (w.authorships ?? []).map((a: any) => a.author?.display_name).filter(Boolean);
      const candidate: PaperCandidate = {
        external_id: anthologyId,
        doi: normalizeDoi(w.doi),
        title: w.title ?? '',
        authors,
        abstract: abstractFromInvertedIndex(w.abstract_inverted_index),
        published_at: w.publication_date ?? null,
        pdf_url: pdfUrl,
        landing_url: landing,
      };
      candidates.push(candidate);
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
