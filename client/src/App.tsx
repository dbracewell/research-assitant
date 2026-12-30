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
                <div><strong>{p.title}</strong></div>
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
        </div>
      )}
    </div>
  );
}
