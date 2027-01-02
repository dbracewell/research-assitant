import { describe, it, expect, vi, afterEach } from 'vitest';
import { ArxivFetcher, OpenAlexFetcher, AclAnthologyFetcher, ACL_ANTHOLOGY_SOURCE_ID, abstractFromInvertedIndex, filterByRecency, parsePublishedDate, parsePublishedYear, recencyCutoff, recentYears } from './fetchers.js';
import { paperMatches } from '../paper-identity.js';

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
  it('sorts by newest submission and uses the exact full-date cutoff', async () => {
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
    const now = new Date();
    const cutoff = recencyCutoff(24, now);
    const lower = `${cutoff.getUTCFullYear()}${String(cutoff.getUTCMonth() + 1).padStart(2, '0')}${String(cutoff.getUTCDate()).padStart(2, '0')}0000`;
    const upper = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}2359`;
    expect(query).toContain(`submittedDate:[${lower} TO ${upper}]`);
    expect(cutoff.getTime()).toBeLessThan(now.getTime());
  });

  it('omits the submittedDate restriction when the window is zero', async () => {
    const fetches: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      fetches.push(url);
      return Promise.resolve(new Response(sampleAtom, { status: 200, headers: { 'content-type': 'application/atom+xml' } }));
    });
    const fetcher = new ArxivFetcher();
    await fetcher.fetchPapers('x', 5, 0);
    const query = new URL(fetches[0]).searchParams.get('search_query') ?? '';
    expect(query).toBe('all:x');
    expect(query).not.toContain('submittedDate');
  });
});

describe('filterByRecency', () => {
  const now = new Date('2026-07-15T12:00:00Z');

  it('compares full dates at the exact cutoff and keeps the cutoff month', () => {
    // 24 months back from 2026-07-15 starts the inclusive window on 2024-07-01.
    const candidates = [
      { external_id: 'a', title: 'Recent', authors: [], published_at: '2026-06-01' },
      { external_id: 'b', title: 'In the window', authors: [], published_at: '2025-08-15' },
      { external_id: 'c', title: 'Cutoff day', authors: [], published_at: '2024-07-01' },
      { external_id: 'd', title: 'Later in cutoff month', authors: [], published_at: '2024-07-20T00:00:00Z' },
      { external_id: 'e', title: 'Just before the cutoff', authors: [], published_at: '2024-06-30' },
      { external_id: 'f', title: 'Aged', authors: [], published_at: '2023-12-31' },
    ];
    const kept = filterByRecency(candidates, 24, now);
    expect(kept.map(c => c.external_id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps candidates without a parsable full date rather than dropping them', () => {
    const candidates = [
      { external_id: 'a', title: 'No date', authors: [], published_at: null },
      { external_id: 'b', title: 'Garbage date', authors: [], published_at: 'unknown' },
      { external_id: 'c', title: 'No such date', authors: [], published_at: '9999-99-99' },
      { external_id: 'd', title: 'Year only', authors: [], published_at: '2020' },
    ];
    const kept = filterByRecency(candidates, 24, now);
    expect(kept.map(c => c.external_id)).toEqual(['a', 'b', 'c', 'd']);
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

describe('parsePublishedDate', () => {
  it('parses full ISO dates and rejects incomplete or invalid dates', () => {
    expect(parsePublishedDate('2024-07-01')?.toISOString()).toBe('2024-07-01T00:00:00.000Z');
    expect(parsePublishedDate('2024-07-20T12:30:00Z')?.toISOString()).toBe('2024-07-20T12:30:00.000Z');
    expect(parsePublishedDate('2024-07')).toBeNull();
    expect(parsePublishedDate('2024')).toBeNull();
    expect(parsePublishedDate('2024-02-30')).toBeNull();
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
        abstract_inverted_index: { 'Open': [0], 'access': [1], 'paper': [2] },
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
    expect(c.abstract).toBe('Open access paper');
    expect(c.landing_url).toBe('https://example.com/landing');
    expect(c.published_at).toBe('2022-05-01');
  });
});

describe('OpenAlex record recovery', () => {
  it('reconstructs abstracts in position order, including repeated words', () => {
    expect(abstractFromInvertedIndex({
      'A': [0],
      'small': [1],
      'test': [2, 4],
      'abstract': [3],
    })).toBe('A small test abstract test');
    expect(abstractFromInvertedIndex({ invalid: 'not-an-array' })).toBeNull();
  });

  it('selects direct PDFs from best_oa_location and all available locations', () => {
    const fetcher = new OpenAlexFetcher();
    const base = {
      title: 'Recovered paper',
      publication_date: '2026-01-01',
      open_access: { is_oa: true, oa_url: 'https://example.com/landing' },
      primary_location: { landing_page_url: 'https://example.com/landing' },
    };
    const candidates = fetcher.mapWorks([
      {
        ...base,
        id: 'https://openalex.org/W301',
        best_oa_location: { pdf_url: 'https://example.com/best.pdf?download=1' },
      },
      {
        ...base,
        id: 'https://openalex.org/W302',
        best_oa_location: { pdf_url: null },
        locations: [
          { is_oa: false, pdf_url: 'https://example.com/closed.pdf' },
          { landing_page_url: 'https://example.com/not-a-pdf' },
          { is_oa: true, pdf_url: 'https://example.com/location.PDF' },
        ],
      },
      {
        ...base,
        id: 'https://openalex.org/W303',
        title: '',
        best_oa_location: { pdf_url: 'https://example.com/blank-title.pdf' },
      },
    ]);

    expect(candidates.map(candidate => candidate.external_id)).toEqual(['W301', 'W302']);
    expect(candidates[0].pdf_url).toBe('https://example.com/best.pdf?download=1');
    expect(candidates[1].pdf_url).toBe('https://example.com/location.PDF');
  });

  it('rejects empty, malformed, and incorrectly shaped JSON responses', async () => {
    for (const body of ['', 'not json', 'null', '{}', '{"results":null}', '{"results":[null]}']) {
      vi.stubGlobal('fetch', () => Promise.resolve(new Response(body, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })));
      await expect(new OpenAlexFetcher().fetchPapers('quantum', 5, 0)).rejects.toThrow();
    }
  });

  it('surfaces HTTP failures instead of returning blank records', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('unavailable', { status: 503 })));
    await expect(new OpenAlexFetcher().fetchPapers('quantum', 5, 0)).rejects.toThrow('503');
  });
});

describe('OpenAlexFetcher recency query', () => {
  it('uses an inclusive full-date filter and omits it for a zero window', async () => {
    const fetches: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      fetches.push(url);
      return Promise.resolve(new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    const fetcher = new OpenAlexFetcher();
    await fetcher.fetchPapers('quantum', 5, 24);
    await fetcher.fetchPapers('quantum', 5, 0);

    expect(fetches).toHaveLength(2);
    const datedFilter = new URL(fetches[0]).searchParams.get('filter') ?? '';
    const undatedFilter = new URL(fetches[1]).searchParams.get('filter') ?? '';
    const expectedDate = recencyCutoff(24, new Date()).toISOString().slice(0, 10);
    expect(datedFilter).toContain('open_access.is_oa:true');
    expect(datedFilter).toContain(`from_publication_date:${expectedDate}`);
    // OpenAlex answers 400 to a >= operator on a date.
    expect(datedFilter).not.toContain('>=');
    expect(datedFilter).not.toContain('publication_year:');
    expect(undatedFilter).toBe('open_access.is_oa:true');
    expect(undatedFilter).not.toContain('publication_date');
  });
});

describe('AclAnthologyFetcher recency query', () => {
  it('uses the ACL source restriction and the same full-date filter', async () => {
    const fetches: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      fetches.push(url);
      return Promise.resolve(new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    });
    const fetcher = new AclAnthologyFetcher();
    await fetcher.fetchPapers('transformer', 5, 24);
    await fetcher.fetchPapers('transformer', 5, 0);

    expect(fetches).toHaveLength(2);
    const datedFilter = new URL(fetches[0]).searchParams.get('filter') ?? '';
    const undatedFilter = new URL(fetches[1]).searchParams.get('filter') ?? '';
    expect(datedFilter).toContain(`from_publication_date:${recencyCutoff(24, new Date()).toISOString().slice(0, 10)}`);
    expect(datedFilter).toContain(`primary_location.source.id:${ACL_ANTHOLOGY_SOURCE_ID}`);
    expect(undatedFilter).toBe(`open_access.is_oa:true,primary_location.source.id:${ACL_ANTHOLOGY_SOURCE_ID}`);
    expect(undatedFilter).not.toContain('publication_date');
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

describe('AclAnthologyFetcher record validation', () => {
  it('excludes non-ACL and lookalike hosts and canonicalizes ACL links', () => {
    const fetcher = new AclAnthologyFetcher();
    const aclWork = {
      id: 'https://openalex.org/W400',
      doi: '10.18653/v1/2020.acl-main.1',
      title: 'ACL Paper',
      primary_location: {
        landing_page_url: 'http://www.aclanthology.org/2020.acl-main.1/?from=search',
        source: { id: `https://openalex.org/${ACL_ANTHOLOGY_SOURCE_ID}`, display_name: 'ACL Anthology' },
      },
    };
    const candidates = fetcher.mapWorks([
      aclWork,
      {
        ...aclWork,
        id: 'https://openalex.org/W401',
        title: 'Other venue',
        doi: null,
        primary_location: { landing_page_url: 'https://arxiv.org/abs/2101.00001' },
      },
      {
        ...aclWork,
        id: 'https://openalex.org/W402',
        title: 'Lookalike host',
        doi: null,
        primary_location: { landing_page_url: 'https://aclanthology.org.evil.example/2020.acl-main.1/' },
      },
      { ...aclWork, id: 'https://openalex.org/W403', title: '' },
      null,
    ]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0].external_id).toBe('2020.acl-main.1');
    expect(candidates[0].landing_url).toBe('https://aclanthology.org/2020.acl-main.1/');
    expect(candidates[0].pdf_url).toBe('https://aclanthology.org/2020.acl-main.1.pdf');
  });

  it('finds ACL IDs on alternate locations and supports legacy IDs', () => {
    const fetcher = new AclAnthologyFetcher();
    const candidates = fetcher.mapWorks([
      {
        id: 'https://openalex.org/W410',
        title: 'Alternate ACL location',
        primary_location: { landing_page_url: 'https://arxiv.org/abs/2101.00001' },
        locations: [{ pdf_url: 'https://aclanthology.org/P19-1001.pdf' }],
      },
      {
        id: 'https://openalex.org/W411',
        title: 'DOI ACL identity',
        doi: 'https://doi.org/10.18653/v1/2021.emnlp-main.2',
        primary_location: { landing_page_url: 'https://example.com/paper' },
      },
    ]);

    expect(candidates.map(candidate => candidate.external_id)).toEqual(['P19-1001', '2021.emnlp-main.2']);
    expect(candidates[0].landing_url).toBe('https://aclanthology.org/P19-1001/');
    expect(candidates[1].pdf_url).toBe('https://aclanthology.org/2021.emnlp-main.2.pdf');
  });

  it('rejects malformed ACL payloads and HTTP errors', async () => {
    for (const body of ['', '{bad json', 'null', '{}', '{"results":{}}', '{"results":[null]}']) {
      vi.stubGlobal('fetch', () => Promise.resolve(new Response(body, { status: 200 })));
      await expect(new AclAnthologyFetcher().fetchPapers('transformer', 5, 0)).rejects.toThrow();
    }
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('unavailable', { status: 503 })));
    await expect(new AclAnthologyFetcher().fetchPapers('transformer', 5, 0)).rejects.toThrow('503');
  });
});

describe('Deduplication across sources', () => {
  it('matches candidates by normalized DOI or title when DOI presence differs', () => {
    const withDoi = { doi: 'https://DOI.org/10.1/ABC', title: 'Test Paper: A Study!' };
    const withoutDoi = { doi: null, title: ' test paper a study ' };
    const other = { doi: null, title: 'Other Paper' };
    expect(paperMatches(withDoi, { doi: '10.1/abc', title: 'Different title' })).toBe(true);
    expect(paperMatches(withDoi, withoutDoi)).toBe(true);
    expect(paperMatches(withoutDoi, withDoi)).toBe(true);
    expect(paperMatches(withDoi, other)).toBe(false);
  });
});
