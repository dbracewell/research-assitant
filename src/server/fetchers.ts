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
 * Parse a publication date in any of the formats our sources emit
 * (ISO 8601 with or without time, or plain YYYY-MM-DD) and return the
 * calendar year, or null when the value is missing or unparsable.
 */
export function parsePublishedYear(publishedAt: string | null | undefined): number | null {
  if (!publishedAt) return null;
  const trimmed = String(publishedAt).trim();
  if (trimmed.length < 4) return null;
  const date = new Date(trimmed);
  if (!Number.isNaN(date.getTime())) {
    return date.getUTCFullYear();
  }
  const year = Number(trimmed.slice(0, 4));
  return Number.isInteger(year) && year > 0 ? year : null;
}

/**
 * Drop candidates whose parsed publication year falls before the most recent
 * `recencyMonths` months, relative to `now`. Candidates without a parsable
 * date are kept: silently dropping papers because a source omitted a field
 * would make searches look empty.
 */
export function filterByRecency(candidates: PaperCandidate[], recencyMonths: number, now = new Date()): PaperCandidate[] {
  if (recencyMonths <= 0) return candidates;
  // The window covers the most recent N calendar months; the cutoff is the
  // first of the month N months back. A negative month rolls the year back on
  // its own, so this is correct for every value of N.
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - recencyMonths, 1));
  return candidates.filter(c => {
    const year = parsePublishedYear(c.published_at);
    if (year === null) return true;
    // Year granularity: keep a paper when its year-start is at or after the
    // cutoff, so a paper from the cutoff month is never dropped.
    return new Date(Date.UTC(year, 0, 1)) >= cutoff;
  });
}

export class ArxivFetcher implements PaperSourceFetcher {
  source = 'arxiv';
  private baseUrl = process.env.ARXIV_API_URL ?? 'https://export.arxiv.org/api/query';
  private timeoutMs = Number(process.env.ARXIV_TIMEOUT_MS ?? 15000);

  async fetchPapers(query: string, maxResults: number, recencyMonths: number): Promise<PaperCandidate[]> {
    const now = new Date();
    // A zero window must not produce an empty date range on the wire; the
    // pipeline already skips the client-side filter in that case.
    const months = Math.max(recencyMonths, 1);
    // The window covers the most recent N calendar months; the cutoff is the
    // first of the month N months back. With months=1 the range is the previous
    // month only, so a zero window never produces an empty date range on the wire.
    const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1));
    const range = `[${formatArxivDate(cutoff)}0000 TO ${formatArxivDate(now)}2359]`;
    // Newest first, bounded to the recency window, so a run returns fresh
    // papers instead of whatever the relevance ranking happens to top.
    const url = `${this.baseUrl}?search_query=all:${encodeURIComponent(query)}+AND+submittedDate:${encodeURIComponent(range)}&start=0&max_results=${maxResults}&sortBy=submittedDate&sortOrder=descending`;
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

export class OpenAlexFetcher implements PaperSourceFetcher {
  source = 'openalex';
  private baseUrl = process.env.OPENALEX_API_URL ?? 'https://api.openalex.org/works';
  private timeoutMs = Number(process.env.OPENALEX_TIMEOUT_MS ?? 15000);
  private mailto = process.env.OPENALEX_MAILTO ?? '';

  async fetchPapers(query: string, maxResults: number, recencyMonths: number): Promise<PaperCandidate[]> {
    const params = new URLSearchParams();
    params.set('search', query);
    // OpenAlex's publication_year filter accepts a year, a single year on each
    // side of the range operator, or a comma list (no span syntax).
    params.set('filter', `open_access.is_oa:true,publication_year:${recentYears(recencyMonths).join(',')}`);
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
      const oaUrl = oa.oa_url;
      if (!oaUrl) continue;
      // Keep only works with a usable open-access PDF URL
      const isPdf = typeof oaUrl === 'string' && oaUrl.toLowerCase().endsWith('.pdf');
      if (!isPdf) continue;
      const authors = (w.authorships ?? []).map((a: any) => a.author?.display_name).filter(Boolean);
      const external_id = w.id?.split('/').pop() ?? w.id ?? '';
      const candidate: PaperCandidate = {
        external_id,
        doi: w.doi ?? null,
        title: w.title ?? '',
        authors,
        abstract: null,
        published_at: w.publication_date ?? null,
        pdf_url: oaUrl,
        landing_url: w.primary_location?.landing_page_url ?? null,
      };
      candidates.push(candidate);
    }
    return candidates;
  }
}

export class AclAnthologyFetcher implements PaperSourceFetcher {
  source = 'acl_anthology';
  private baseUrl = process.env.OPENALEX_API_URL ?? 'https://api.openalex.org/works';
  private timeoutMs = Number(process.env.ACL_TIMEOUT_MS ?? 15000);
  private mailto = process.env.OPENALEX_MAILTO ?? '';

  async fetchPapers(query: string, maxResults: number, recencyMonths: number): Promise<PaperCandidate[]> {
    const params = new URLSearchParams();
    params.set('search', query);
    // Same recency window as OpenAlex: see the year-list note there.
    params.set('filter', `open_access.is_oa:true,publication_year:${recentYears(recencyMonths).join(',')}`);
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
        doi: w.doi ?? null,
        title: w.title ?? '',
        authors,
        abstract: null,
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
