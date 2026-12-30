import { useEffect, useState } from 'react';

type Interest = {
  id: number;
  name: string;
  query: string;
  created_at: string;
};

type Paper = {
  id: number;
  interest_id: number;
  source: string;
  external_id: string;
  title: string;
  authors: string[];
  published_at: string | null;
  pdf_url: string | null;
  landing_url: string | null;
  extraction_status: string | null;
  page_count: number | null;
  word_count: number | null;
  extracted_text: string | null;
  extraction_error: string | null;
};

export default function App() {
  const [interests, setInterests] = useState<Interest[]>([]);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [papers, setPapers] = useState<Paper[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [selectedPaperId, setSelectedPaperId] = useState<number | null>(null);
  const [extracting, setExtracting] = useState<number | null>(null);

  const load = async () => {
    const res = await fetch('/api/interests');
    if (res.ok) {
      setInterests(await res.json());
    }
  };

  const loadPapers = async (interestId: number) => {
    const res = await fetch(`/api/papers?interestId=${interestId}`);
    if (res.ok) {
      setPapers(await res.json());
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/interests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, query }),
      });
      if (!res.ok) {
        const data = await res.json();
        const msg = data?.errors?.fieldErrors?.name?.[0] ?? data?.errors?.fieldErrors?.query?.[0] ?? 'Invalid input';
        setError(msg);
        setLoading(false);
        return;
      }
      setName('');
      setQuery('');
      await load();
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: number) => {
    await fetch(`/api/interests/${id}`, { method: 'DELETE' });
    await load();
  };

  const handleSelect = async (id: number) => {
    setSelectedId(id);
    setRunError(null);
    await loadPapers(id);
  };

  const handleRun = async (id: number) => {
    setRunning(true);
    setRunError(null);
    try {
      const res = await fetch(`/api/interests/${id}/run`, { method: 'POST' });
      const data = await res.json();
      if (!data.success) {
        setRunError(data.error ?? 'Run failed');
      } else {
        await loadPapers(id);
      }
    } catch {
      setRunError('Network error');
    } finally {
      setRunning(false);
    }
  };

  const handleRetryExtraction = async (paperId: number) => {
    setExtracting(paperId);
    try {
      const res = await fetch(`/api/papers/${paperId}/extract`, { method: 'POST' });
      const data = await res.json();
      if (selectedId) {
        await loadPapers(selectedId);
      }
    } catch {}
    finally {
      setExtracting(null);
    }
  };

  return (
    <div style={{ maxWidth: 800, margin: '2rem auto', fontFamily: 'system-ui' }}>
      <h1>Research Interests</h1>
      <form onSubmit={handleSubmit} style={{ display: 'grid', gap: '0.5rem', marginBottom: '1rem' }}>
        <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <input placeholder="Query" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" disabled={loading}>Add</button>
        {error && <div style={{ color: 'red' }}>{error}</div>}
      </form>
      <ul>
        {interests.map((i) => (
          <li key={i.id} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem', alignItems: 'center' }}>
            <div>
              <strong onClick={() => handleSelect(i.id)} style={{ cursor: 'pointer' }}>{i.name}</strong> — <em>{i.query}</em>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button onClick={() => handleRun(i.id)} disabled={running && selectedId === i.id}>Run Search</button>
              <button onClick={() => handleDelete(i.id)}>Delete</button>
            </div>
          </li>
        ))}
      </ul>
      {selectedId && (
        <div style={{ marginTop: '2rem' }}>
          <h2>Papers</h2>
          {runError && <div style={{ color: 'red', marginBottom: '0.5rem' }}>{runError}</div>}
          {running && <div>Running search...</div>}
          <ul>
            {papers.filter(p => p.interest_id === selectedId).map(p => (
              <li key={p.id} style={{ marginBottom: '0.75rem' }}>
                <div><strong style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setSelectedPaperId(p.id)}>{p.title}</strong></div>
                <div style={{ fontSize: '0.9rem', color: '#555' }}>{p.authors.join(', ')}</div>
                <div style={{ fontSize: '0.85rem' }}>
                  {p.pdf_url && <a href={p.pdf_url} target="_blank" rel="noopener noreferrer">PDF</a>}
                  {p.landing_url && p.pdf_url && ' | '}
                  {p.landing_url && <a href={p.landing_url} target="_blank" rel="noopener noreferrer">Landing</a>}
                </div>
              </li>
            ))}
          </ul>
          {papers.filter(p => p.interest_id === selectedId).length === 0 && <div>No papers yet.</div>}
          {selectedPaperId && (() => {
            const p = papers.find(pp => pp.id === selectedPaperId);
            if (!p) return null;
            return (
              <div style={{ marginTop: '1.5rem', border: '1px solid #ddd', padding: '1rem', borderRadius: '6px' }}>
                <h3 style={{ marginTop: 0 }}>{p.title}</h3>
                <div style={{ fontSize: '0.9rem', color: '#555', marginBottom: '0.5rem' }}>{p.authors.join(', ')}</div>
                <div style={{ marginBottom: '0.5rem' }}>
                  Status: <strong>{p.extraction_status ?? 'pending'}</strong>
                  {p.page_count !== null && <> | Pages: {p.page_count}</>}
                  {p.word_count !== null && <> | Words: {p.word_count}</>}
                </div>
                {p.extraction_error && <div style={{ color: 'red', marginBottom: '0.5rem' }}>Error: {p.extraction_error}</div>}
                <div style={{ marginBottom: '0.5rem' }}>
                  {p.extraction_status === 'failed' && (
                    <button onClick={() => handleRetryExtraction(p.id)} disabled={extracting === p.id}>
                      {extracting === p.id ? 'Retrying...' : 'Retry Extraction'}
                    </button>
                  )}
                  {p.extraction_status === 'extracted' && p.extracted_text && (
                    <details>
                      <summary>Extracted text preview</summary>
                      <pre style={{ whiteSpace: 'pre-wrap', maxHeight: '300px', overflow: 'auto', background: '#f7f7f7', padding: '0.5rem', borderRadius: '4px' }}>
                        {p.extracted_text.slice(0, 2000)}
                      </pre>
                    </details>
                  )}
                  {p.extraction_status === 'pending' && <div>Extraction pending...</div>}
                  {p.extraction_status === null && (
                    <button onClick={() => handleRetryExtraction(p.id)} disabled={extracting === p.id}>
                      {extracting === p.id ? 'Extracting...' : 'Extract PDF'}
                    </button>
                  )}
                </div>
                <div style={{ fontSize: '0.85rem' }}>
                  {p.pdf_url && <a href={p.pdf_url} target="_blank" rel="noopener noreferrer">PDF</a>}
                  {p.landing_url && p.pdf_url && ' | '}
                  {p.landing_url && <a href={p.landing_url} target="_blank" rel="noopener noreferrer">Landing</a>}
                </div>
                <button style={{ marginTop: '0.5rem' }} onClick={() => setSelectedPaperId(null)}>Close</button>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
