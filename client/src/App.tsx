import { useEffect, useState } from 'react';

type Interest = {
  id: number;
  name: string;
  query: string;
  created_at: string;
};

export default function App() {
  const [interests, setInterests] = useState<Interest[]>([]);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    const res = await fetch('/api/interests');
    if (res.ok) {
      setInterests(await res.json());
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

  return (
    <div style={{ maxWidth: 600, margin: '2rem auto', fontFamily: 'system-ui' }}>
      <h1>Research Interests</h1>
      <form onSubmit={handleSubmit} style={{ display: 'grid', gap: '0.5rem', marginBottom: '1rem' }}>
        <input
          placeholder="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          placeholder="Query"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="submit" disabled={loading}>Add</button>
        {error && <div style={{ color: 'red' }}>{error}</div>}
      </form>
      <ul>
        {interests.map((i) => (
          <li key={i.id} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
            <div>
              <strong>{i.name}</strong> — <em>{i.query}</em>
            </div>
            <button onClick={() => handleDelete(i.id)}>Delete</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
