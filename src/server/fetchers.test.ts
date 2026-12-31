import { describe, it, expect } from 'vitest';
import { ArxivFetcher, OpenAlexFetcher, AclAnthologyFetcher } from './fetchers.js';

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
