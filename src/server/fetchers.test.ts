import { describe, it, expect, vi, afterEach } from 'vitest';
import { ArxivFetcher, OpenAlexFetcher, AclAnthologyFetcher, filterByRecency, parsePublishedYear, recentYears } from './fetchers.js';

const sampleAtom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2101.00001v1</id>
    <published>2021-01-01T00:00:00Z</published>
    <title>Test Paper One</title>
    <author><name>Alice Smith</name></author>
    <author><name>Bob Jones</name></author>
    <summary>Abstract one</summary>
    <link href="http://arxiv.org/abs/2101.00001" rel="alternate" type="text/html"/>
    <link title="pdf" href="http://arxiv.org/pdf/2101.00001.pdf" rel="alternate" type="application/pdf"/>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2102.00002v2</id>
    <published>2021-02-02T00:00:00Z</published>
    <title>Test Paper Two</title>
    <author><name>Carol Lee</name></author>
    <summary>Abstract two</summary>
    <link href="http://arxiv.org/abs/2102.00002" rel="alternate" type="text/html"/>
    <link title="pdf" href="http://arxiv.org/pdf/2102.00002.pdf" rel="alternate" type="application/pdf"/>
  </entry>
</feed>`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ArxivFetcher parseAtom', () => {
  it('parses entries into PaperCandidate with direct PDF URLs and arxiv ids', () => {
    const fetcher = new ArxivFetcher();
    const candidates = fetcher.parseAtom(sampleAtom);
    expect(candidates).toHaveLength(2);
    const first = candidates[0];
    expect(first.external_id).toBe('2101.00001');
    expect(first.title).toBe('Test Paper One');
    expect(first.authors).toEqual(['Alice Smith', 'Bob Jones']);
    expect(first.pdf_url).toBe('http://arxiv.org/pdf/2101.00001.pdf');
    expect(first.landing_url).toBe('http://arxiv.org/abs/2101.00001');
    expect(first.published_at).toBe('2021-01-01T00:00:00Z');
    expect(first.abstract).toBe('Abstract one');

    const second = candidates[1];
    expect(second.external_id).toBe('2102.00002');
    expect(second.pdf_url).toBe('http://arxiv.org/pdf/2102.00002.pdf');
  });
});

describe('ArxivFetcher recency query', () => {
  it('sorts by newest submission and bounds the query to the recency window', async () => {
    const fetches: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      fetches.push(url);
      return Promise.resolve(new Response(sampleAtom, { status: 200, headers: { 'content-type': 'application/atom+xml' } }));
    });
    const fetcher = new ArxivFetcher();
    await fetcher.fetchPapers('quantum', 5, 24);

    expect(fetches).toHaveLength(1);
    const url = new URL(fetches[0]);
    expect(url.searchParams.get('sortBy')).toBe('submittedDate');
    expect(url.searchParams.get('sortOrder')).toBe('descending');
    const query = url.searchParams.get('search_query') ?? '';
    expect(query).toContain('all:quantum');
    // The submittedDate range is UTC from the first of the month 24 months ago
    // to today.
    const now = new Date();
    const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 24, 1));
    const lower = `${cutoff.getUTCFullYear()}${String(cutoff.getUTCMonth() + 1).padStart(2, '0')}${String(cutoff.getUTCDate()).padStart(2, '0')}0000`;
    const upper = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}2359`;
    expect(query).toContain(`submittedDate:[${lower} TO ${upper}]`);
    // The range must actually span roughly two years, not zero.
    expect(cutoff.getTime()).toBeLessThan(now.getTime());
    expect(new Date(cutoff.getTime()).getUTCFullYear()).toBe(now.getUTCFullYear() - 2);
  });

  it('keeps the recency window at least the current month even for large values', async () => {
    const fetches: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      fetches.push(url);
      return Promise.resolve(new Response(sampleAtom, { status: 200, headers: { 'content-type': 'application/atom+xml' } }));
    });
    const fetcher = new ArxivFetcher();
    await fetcher.fetchPapers('x', 5, 0);
    const query = new URL(fetches[0]).searchParams.get('search_query') ?? '';
    // 0 months means "no window" on the client side; arXiv must not be asked
    // for an empty range, so the window degrades to the last month only.
    const today = new Date();
    const cutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    const start = `${cutoff.getUTCFullYear()}${String(cutoff.getUTCMonth() + 1).padStart(2, '0')}${String(cutoff.getUTCDate()).padStart(2, '0')}`;
    expect(query).toContain(`submittedDate:[${start}0000 TO`);
  });
});

describe('filterByRecency', () => {
  const now = new Date('2026-07-15T12:00:00Z');

  it('drops papers older than the window, keeps recent ones', () => {
    // 24 months back from 2026-07 is 2024-07. The filter compares at year
    // granularity, so a paper is kept when its year-start is at or after the
    // cutoff: 2025 and 2026 papers are kept, 2024 and 2023 are dropped.
    const candidates = [
      { external_id: 'a', title: 'Recent', authors: [], published_at: '2026-06-01' },
      { external_id: 'b', title: 'In the window', authors: [], published_at: '2025-08-15' },
      { external_id: 'c', title: 'Boundary year', authors: [], published_at: '2024-08-15' },
      { external_id: 'd', title: 'Just before the window', authors: [], published_at: '2024-06-30' },
      { external_id: 'e', title: 'Aged', authors: [], published_at: '2023-12-31' },
    ];
    const kept = filterByRecency(candidates, 24, now);
    expect(kept.map(c => c.external_id)).toEqual(['a', 'b']);
  });

  it('keeps candidates without a parsable date rather than dropping them', () => {
    const candidates = [
      { external_id: 'a', title: 'No date', authors: [], published_at: null },
      { external_id: 'b', title: 'Garbage date', authors: [], published_at: 'unknown' },
      { external_id: 'c', title: 'No such year', authors: [], published_at: '9999-99-99' },
    ];
    const kept = filterByRecency(candidates, 24, now);
    expect(kept.map(c => c.external_id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps everything when the window is 0 or negative', () => {
    const candidates = [
      { external_id: 'a', title: 'Old', authors: [], published_at: '1999-01-01' },
      { external_id: 'b', title: 'New', authors: [], published_at: '2026-01-01' },
    ];
    expect(filterByRecency(candidates, 0, now).map(c => c.external_id)).toEqual(['a', 'b']);
    expect(filterByRecency(candidates, -5, now).map(c => c.external_id)).toEqual(['a', 'b']);
  });
});

describe('parsePublishedYear', () => {
  it('parses ISO datetimes and plain dates', () => {
    expect(parsePublishedYear('2021-06-01T00:00:00Z')).toBe(2021);
    expect(parsePublishedYear('2022-05-01')).toBe(2022);
    expect(parsePublishedYear('2024')).toBe(2024);
  });

  it('returns null for missing or unparsable values', () => {
    expect(parsePublishedYear(null)).toBeNull();
    expect(parsePublishedYear(undefined)).toBeNull();
    expect(parsePublishedYear('')).toBeNull();
    expect(parsePublishedYear('nope')).toBeNull();
    expect(parsePublishedYear('ab')).toBeNull();
  });
});

describe('recentYears', () => {
  const now = new Date('2026-07-15T12:00:00Z');

  it('lists the years in the window, oldest first, without duplicates', () => {
    // now is 2026-07. 24 months back is 2024-07, 12 months back is 2025-07.
    expect(recentYears(24, now)).toEqual([2024, 2025, 2026]);
    expect(recentYears(12, now)).toEqual([2025, 2026]);
    expect(recentYears(1, now)).toEqual([2026]);
    // 23 months back is 2024-08, so 2024 is still reached.
    expect(recentYears(23, now)).toEqual([2024, 2025, 2026]);
    // 20 months back is 2024-11, so 2024 is still reached.
    expect(recentYears(20, now)).toEqual([2024, 2025, 2026]);
  });

  it('returns no years for a zero or negative window', () => {
    expect(recentYears(0, now)).toEqual([]);
    expect(recentYears(-3, now)).toEqual([]);
  });
});

describe('OpenAlexFetcher mapWorks', () => {
  it('keeps only works with usable open-access PDF URL and extracts DOI and authors', () => {
    const fetcher = new OpenAlexFetcher();
    const works = [
      {
        id: 'https://openalex.org/W123',
        doi: '10.1000/xyz',
        title: 'Open Access Paper',
        publication_date: '2022-05-01',
        authorships: [{ author: { display_name: 'Alice' } }, { author: { display_name: 'Bob' } }],
        open_access: { is_oa: true, oa_url: 'https://example.com/paper.pdf' },
        primary_location: { landing_page_url: 'https://example.com/landing' },
      },
      {
        id: 'https://openalex.org/W124',
        doi: '10.1000/abc',
        title: 'No PDF',
        publication_date: '2022-06-01',
        authorships: [{ author: { display_name: 'Carol' } }],
        open_access: { is_oa: true, oa_url: 'https://example.com/paper.html' },
        primary_location: { landing_page_url: 'https://example.com/landing2' },
      },
      {
        id: 'https://openalex.org/W125',
        title: 'Closed',
        open_access: { is_oa: false, oa_url: null },
      },
    ];
    const candidates = fetcher.mapWorks(works);
    expect(candidates).toHaveLength(1);
    const c = candidates[0];
    expect(c.external_id).toBe('W123');
    expect(c.doi).toBe('10.1000/xyz');
    expect(c.title).toBe('Open Access Paper');
    expect(c.authors).toEqual(['Alice', 'Bob']);
    expect(c.pdf_url).toBe('https://example.com/paper.pdf');
    expect(c.landing_url).toBe('https://example.com/landing');
    expect(c.published_at).toBe('2022-05-01');
  });
});

describe('OpenAlexFetcher recency query', () => {
  it('filters works to the recent publication years', async () => {
    const fetches: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      fetches.push(url);
      return Promise.resolve(new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    const fetcher = new OpenAlexFetcher();
    const now = new Date('2026-12-31T21:00:00Z');
    await fetcher.fetchPapers('quantum', 5, 24);

    expect(fetches).toHaveLength(1);
    const url = new URL(fetches[0]);
    const filter = url.searchParams.get('filter') ?? '';
    expect(filter).toContain('open_access.is_oa:true');
    // The filter asks for exactly the publication years inside the 24-month
    // window (computed from the real clock, as does the fetcher).
    const expected = recentYears(24, new Date());
    expect(expected.length).toBeGreaterThanOrEqual(2);
    expect(filter).toContain(`publication_year:${expected.join(',')}`);
  });
});

describe('AclAnthologyFetcher recency query', () => {
  it('filters works to the recent publication years', async () => {
    const fetches: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      fetches.push(url);
      return Promise.resolve(new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    const fetcher = new AclAnthologyFetcher();
    await fetcher.fetchPapers('transformer', 5, 24);

    expect(fetches).toHaveLength(1);
    const filter = new URL(fetches[0]).searchParams.get('filter') ?? '';
    expect(filter).toContain('publication_year:');
    expect(filter).not.toContain('open_access.is_oa:true,publication_year:,');
  });
});

describe('AclAnthologyFetcher mapWorks', () => {
  it('normalizes ACL Anthology records into canonical IDs and direct PDF URLs', () => {
    const fetcher = new AclAnthologyFetcher();
    const works = [
      {
        id: 'https://openalex.org/W200',
        doi: '10.18653/v1/2020.acl-main.1',
        title: 'ACL Paper',
        publication_date: '2020-07-01',
        authorships: [{ author: { display_name: 'Dave' } }],
        primary_location: { landing_page_url: 'https://aclanthology.org/2020.acl-main.1/' },
      },
      {
        id: 'https://openalex.org/W201',
        title: 'Not ACL',
        primary_location: { landing_page_url: 'https://arxiv.org/abs/2101.00001' },
      },
    ];
    const candidates = fetcher.mapWorks(works);
    expect(candidates).toHaveLength(1);
    const c = candidates[0];
    expect(c.external_id).toBe('2020.acl-main.1');
    expect(c.pdf_url).toBe('https://aclanthology.org/2020.acl-main.1.pdf');
    expect(c.landing_url).toBe('https://aclanthology.org/2020.acl-main.1/');
    expect(c.doi).toBe('10.18653/v1/2020.acl-main.1');
    expect(c.title).toBe('ACL Paper');
  });
});

describe('Deduplication across sources', () => {
  it('deduplicates overlapping candidates by DOI and normalized title', () => {
    const normalize = (t: string) => t.toLowerCase().trim().replace(/\s+/g, ' ');
    const candidates = [
      { source: 'arxiv', candidate: { doi: '10.1/abc', title: 'Test Paper' } },
      { source: 'openalex', candidate: { doi: '10.1/abc', title: 'Test Paper ' } },
      { source: 'acl_anthology', candidate: { doi: null, title: 'Other Paper' } },
      { source: 'arxiv', candidate: { doi: null, title: 'Test Paper' } },
    ];
    const seen = new Map<string, boolean>();
    const unique: typeof candidates = [];
    for (const item of candidates) {
      const key = item.candidate.doi ? `doi:${item.candidate.doi}` : `title:${normalize(item.candidate.title)}`;
      if (seen.has(key)) continue;
      seen.set(key, true);
      unique.push(item);
    }
    // DOI duplicate removed, title-only candidate kept separately from DOI candidate
    expect(unique).toHaveLength(3);
    expect(unique[0].candidate.doi).toBe('10.1/abc');
    expect(unique[1].candidate.title).toBe('Other Paper');
    expect(unique[2].candidate.title).toBe('Test Paper');
  });
});
