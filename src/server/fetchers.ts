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
  fetchPapers(query: string, maxResults: number): Promise<PaperCandidate[]>;
}

export const MAX_PAPERS_PER_SOURCE = Number(process.env.MAX_PAPERS_PER_SOURCE ?? 5);

export class ArxivFetcher implements PaperSourceFetcher {
  source = 'arxiv';
  private baseUrl = process.env.ARXIV_API_URL ?? 'https://export.arxiv.org/api/query';
  private timeoutMs = Number(process.env.ARXIV_TIMEOUT_MS ?? 15000);

  async fetchPapers(query: string, maxResults: number): Promise<PaperCandidate[]> {
    const url = `${this.baseUrl}?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${maxResults}&sortBy=relevance&sortOrder=descending`;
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
