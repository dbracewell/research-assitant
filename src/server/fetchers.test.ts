import { describe, it, expect } from 'vitest';
import { ArxivFetcher } from './fetchers.js';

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
