import { useEffect, useState } from 'react';

const NOTE_MAX_LENGTH = 500;

const triageButtonStyle: React.CSSProperties = {
  fontSize: '0.8rem',
  padding: '0.15rem 0.5rem',
  borderRadius: '4px',
};

type Interest = {
  id: number;
  name: string;
  query: string;
  created_at: string;
  sources_enabled?: string;
  cron_expression?: string | null;
  schedule_enabled?: number | null;
  next_run_at?: string | null;
};

type Run = {
  id: number;
  interest_id: number;
  trigger: 'scheduled' | 'manual';
  status: 'running' | 'completed' | 'failed';
  papers_found: number;
  pdfs_extracted: number;
  papers_analyzed: number;
  error_summary: string | null;
  started_at: string;
  finished_at: string | null;
};

type Paper = {
  id: number;
  interest_id: number;
  source: string;
  external_id: string;
  title: string;
  authors: string[];
  abstract: string | null;
  published_at: string | null;
  pdf_url: string | null;
  landing_url: string | null;
  extraction_status: string | null;
  page_count: number | null;
  word_count: number | null;
  extraction_error: string | null;
  analysis_status: string | null;
  summary: string | null;
  analysis_error: string | null;
  dismissed: number;
  note: string | null;
};

type ResearchIdea = {
  id: number;
  paper_id: number;
  title: string;
  gap_description: string;
  proposed_followup: string;
  created_at: string;
  starred: number;
  note: string | null;
};

type IdeaWithPaper = ResearchIdea & {
  paper_title: string;
  pdf_url: string | null;
  interest_id: number;
  paper_dismissed: number;
};

type PaperFilters = {
  keyword: string;
  source: 'all' | 'arxiv' | 'openalex' | 'acl_anthology';
  status: 'all' | 'pending' | 'extracted' | 'analyzed' | 'failed';
  includeDismissed: boolean;
};

type IdeaFilters = {
  keyword: string;
  starredOnly: boolean;
};

const emptyPaperFilters: PaperFilters = {
  keyword: '',
  source: 'all',
  status: 'all',
  includeDismissed: false,
};

const emptyIdeaFilters: IdeaFilters = {
  keyword: '',
  starredOnly: false,
};

function paperSourceFilter(value: string): PaperFilters['source'] {
  if (value === 'arxiv' || value === 'openalex' || value === 'acl_anthology') return value;
  return 'all';
}

function processingStatusFilter(value: string): PaperFilters['status'] {
  if (value === 'pending' || value === 'extracted' || value === 'analyzed' || value === 'failed') return value;
  return 'all';
}

async function responseError(res: Response, fallback: string): Promise<string> {
  const data: unknown = await res.json().catch(() => null);
  if (typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string') {
    return data.error;
  }
  return fallback;
}

type NoteEditorProps = {
  initialNote: string;
  onSave: (value: string) => void;
  saving: boolean;
  saved: boolean;
};

function NoteEditor({ initialNote, onSave, saving, saved }: NoteEditorProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initialNote);
  const dirty = editing && value !== initialNote;

  return (
    <div style={{ marginTop: '0.5rem' }}>
      {editing ? (
        <div style={{ display: 'grid', gap: '0.4rem' }}>
          <textarea
            value={value}
            onChange={(e) => setValue(e.target.value.slice(0, NOTE_MAX_LENGTH))}
            maxLength={NOTE_MAX_LENGTH}
            placeholder="Short personal note (max 500 characters)"
            rows={2}
            style={{ width: '100%', fontSize: '0.85rem', fontFamily: 'inherit' }}
          />
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <button
              onClick={() => {
                setEditing(false);
                if (value !== initialNote) {
                  onSave(value);
                } else {
                  setValue(initialNote);
                }
              }}
              disabled={saving || !dirty}
              style={triageButtonStyle}
            >
              {saving ? 'Saving...' : 'Save note'}
            </button>
            <button
              onClick={() => {
                setValue(initialNote);
                setEditing(false);
              }}
              disabled={saving}
              style={triageButtonStyle}
            >
              Cancel
            </button>
            <span style={{ fontSize: '0.75rem', color: '#888' }}>{value.length}/{NOTE_MAX_LENGTH}</span>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          {initialNote ? (
            <span style={{ fontSize: '0.85rem', color: '#555', flex: 1 }}>Note: {initialNote}</span>
          ) : null}
          <button onClick={() => setEditing(true)} style={triageButtonStyle} title="Edit note">
            {initialNote ? 'Edit note' : 'Add note'}
          </button>
          {saved && !editing && <span style={{ color: 'green', fontSize: '0.8rem' }}>Saved</span>}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [interests, setInterests] = useState<Interest[]>([]);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [sources, setSources] = useState({ arxiv: true, openalex: true, acl_anthology: true });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [papers, setPapers] = useState<Paper[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [selectedPaperId, setSelectedPaperId] = useState<number | null>(null);
  const [extracting, setExtracting] = useState<number | null>(null);
  const [analyzing, setAnalyzing] = useState<number | null>(null);
  const [tab, setTab] = useState<'papers' | 'ideas' | 'runs'>('papers');
  const [ideas, setIdeas] = useState<IdeaWithPaper[]>([]);
  const [paperIdeas, setPaperIdeas] = useState<ResearchIdea[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [cronExpr, setCronExpr] = useState('');
  const [cronError, setCronError] = useState<string | null>(null);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [paperFilters, setPaperFilters] = useState<PaperFilters>(emptyPaperFilters);
  const [ideaFilters, setIdeaFilters] = useState<IdeaFilters>(emptyIdeaFilters);
  const [listError, setListError] = useState<string | null>(null);
  const [triageError, setTriageError] = useState<string | null>(null);
  const [savingTriageId, setSavingTriageId] = useState<string | null>(null);
  const [noteSavedId, setNoteSavedId] = useState<string | null>(null);

  const load = async () => {
    const res = await fetch('/api/interests');
    if (res.ok) {
      setInterests(await res.json());
    }
  };

  const loadRuns = async (interestId: number) => {
    const res = await fetch(`/api/runs?interestId=${interestId}`);
    if (res.ok) {
      setRuns(await res.json());
    } else {
      setRuns([]);
    }
  };

  const loadPapers = async (interestId: number, filters: PaperFilters = paperFilters) => {
    const params = new URLSearchParams({ interestId: String(interestId) });
    if (filters.keyword.trim()) params.set('keyword', filters.keyword.trim());
    if (filters.source !== 'all') params.set('source', filters.source);
    if (filters.status !== 'all') params.set('status', filters.status);
    if (filters.includeDismissed) params.set('includeDismissed', 'true');
    setListError(null);
    try {
      const res = await fetch(`/api/papers?${params.toString()}`);
      if (res.ok) {
        setPapers(await res.json());
      } else {
        setPapers([]);
        setListError(await responseError(res, 'Could not load papers'));
      }
    } catch {
      setPapers([]);
      setListError('Network error while loading papers');
    }
  };

  const loadIdeas = async (interestId: number, filters: IdeaFilters = ideaFilters) => {
    const params = new URLSearchParams({ interestId: String(interestId) });
    if (filters.keyword.trim()) params.set('keyword', filters.keyword.trim());
    if (filters.starredOnly) params.set('starredOnly', 'true');
    setListError(null);
    try {
      const res = await fetch(`/api/ideas?${params.toString()}`);
      if (res.ok) {
        setIdeas(await res.json());
      } else {
        setIdeas([]);
        setListError(await responseError(res, 'Could not load ideas'));
      }
    } catch {
      setIdeas([]);
      setListError('Network error while loading ideas');
    }
  };

  const loadPaperIdeas = async (paperId: number) => {
    const res = await fetch(`/api/papers/${paperId}/ideas`);
    if (res.ok) {
      setPaperIdeas(await res.json());
    } else {
      setPaperIdeas([]);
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
        body: JSON.stringify({ name, query, sources }),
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
      setSources({ arxiv: true, openalex: true, acl_anthology: true });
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
    setSelectedPaperId(null);
    setPaperFilters(emptyPaperFilters);
    setIdeaFilters(emptyIdeaFilters);
    setRunError(null);
    setListError(null);
    setTab('papers');
    await loadPapers(id, emptyPaperFilters);
  };

  const handleTab = async (next: 'papers' | 'ideas' | 'runs') => {
    setTab(next);
    setTriageError(null);
    if (next === 'ideas' && selectedId) {
      await loadIdeas(selectedId, ideaFilters);
    }
    if (next === 'runs' && selectedId) {
      await loadRuns(selectedId);
    }
  };

  const updatePaperFilters = (patch: Partial<PaperFilters>) => {
    const next = { ...paperFilters, ...patch };
    setPaperFilters(next);
    if (selectedId) void loadPapers(selectedId, next);
  };

  const updateIdeaFilters = (patch: Partial<IdeaFilters>) => {
    const next = { ...ideaFilters, ...patch };
    setIdeaFilters(next);
    if (selectedId) void loadIdeas(selectedId, next);
  };

  const toggleDismissed = async (paper: Paper) => {
    const next = paper.dismissed === 1 ? false : true;
    setSavingTriageId(`paper-${paper.id}`);
    setTriageError(null);
    try {
      const res = await fetch(`/api/papers/${paper.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dismissed: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setTriageError(data?.error ?? 'Update failed');
        return;
      }
      await loadPapers(paper.interest_id, paperFilters);
    } catch {
      setTriageError('Network error');
    } finally {
      setSavingTriageId(null);
    }
  };

  const toggleStarred = async (idea: IdeaWithPaper) => {
    const next = idea.starred === 1 ? false : true;
    setSavingTriageId(`idea-${idea.id}`);
    setTriageError(null);
    try {
      const res = await fetch(`/api/ideas/${idea.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ starred: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setTriageError(data?.error ?? 'Update failed');
        return;
      }
      await loadIdeas(idea.interest_id, ideaFilters);
    } catch {
      setTriageError('Network error');
    } finally {
      setSavingTriageId(null);
    }
  };

  const saveNote = async (kind: 'paper' | 'idea', id: number, current: string | null) => {
    const target = `${kind}-${id}`;
    setSavingTriageId(target);
    setTriageError(null);
    try {
      const res = await fetch(`/api/${kind}s/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: current ?? '' }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.errors?.fieldErrors?.note) {
          setTriageError(data.errors.fieldErrors.note.join(', '));
        } else {
          setTriageError(data?.error ?? 'Update failed');
        }
        return;
      }
      if (kind === 'paper') {
        if (selectedId) await loadPapers(selectedId, paperFilters);
        if (selectedPaperId === id) {
          await loadPaperIdeas(id);
        }
      } else if (selectedId) {
        await loadIdeas(selectedId, ideaFilters);
      }
      setNoteSavedId(target);
      setTimeout(() => setNoteSavedId((v) => (v === target ? null : v)), 2000);
    } catch {
      setTriageError('Network error');
    } finally {
      setSavingTriageId(null);
    }
  };

  const openScheduleEditor = (interest: Interest) => {
    setCronExpr(interest.cron_expression ?? '');
    setCronError(null);
  };

  const saveSchedule = async (id: number, enabled: boolean, expression: string) => {
    setSavingSchedule(true);
    setCronError(null);
    try {
      const body: Record<string, unknown> = { schedule_enabled: enabled };
      if (expression.trim()) {
        body.cron_expression = expression.trim();
      }
      const res = await fetch(`/api/interests/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        const msg = data?.error ?? data?.errors?.fieldErrors?.cron_expression?.[0] ?? 'Invalid schedule';
        setCronError(msg);
        return;
      }
      await load();
      if (selectedId === id) {
        await loadRuns(id);
      }
    } catch {
      setCronError('Network error');
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleRun = async (id: number) => {
    setSelectedId(id);
    setPaperFilters(emptyPaperFilters);
    setIdeaFilters(emptyIdeaFilters);
    setTab('papers');
    setRunning(true);
    setRunError(null);
    try {
      const res = await fetch(`/api/interests/${id}/run`, { method: 'POST' });
      const data = await res.json();
      const paperCount = Number(data.stored ?? 0);
      if (!data.success) {
        setRunError(data.error ?? 'Run failed');
      } else if (paperCount === 0) {
        setRunError('Run finished but no new papers were found.');
      }
      if (data.warnings && data.warnings.length > 0) {
        const msgs = data.warnings.map((w: any) => `${w.source}: ${w.error}`).join('; ');
        setRunError((prev) => `${prev ? prev + ' ' : ''}Source warnings: ${msgs}`);
      }
      await loadPapers(id, emptyPaperFilters);
    } catch {
      setRunError('Network error');
    } finally {
      setRunning(false);
    }
  };

  const handleRetryExtraction = async (paperId: number) => {
    setExtracting(paperId);
    try {
      await fetch(`/api/papers/${paperId}/extract`, { method: 'POST' });
      if (selectedId) {
        await loadPapers(selectedId);
      }
    } catch {}
    finally {
      setExtracting(null);
    }
  };

  const handleAnalyze = async (paperId: number) => {
    setAnalyzing(paperId);
    try {
      const res = await fetch(`/api/papers/${paperId}/analyze`, { method: 'POST' });
      await res.json().catch(() => null);
      if (selectedId) {
        await loadPapers(selectedId);
      }
      if (selectedPaperId === paperId) {
        await loadPaperIdeas(paperId);
      }
      if (selectedId) await loadIdeas(selectedId, ideaFilters);
    } catch {}
    finally {
      setAnalyzing(null);
    }
  };

  return (
    <div style={{ maxWidth: 800, margin: '2rem auto', fontFamily: 'system-ui' }}>
      <h1>Research Interests</h1>
      {runError && !selectedId && (
        <div style={{ color: 'red', background: '#fff0f0', border: '1px solid #f5c2c2', borderRadius: '4px', padding: '0.5rem', marginBottom: '1rem' }}>
          {runError}
        </div>
      )}
      <form onSubmit={handleSubmit} style={{ display: 'grid', gap: '0.5rem', marginBottom: '1rem' }}>
        <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <input placeholder="Query" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
          <label><input type="checkbox" checked={sources.arxiv} onChange={e => setSources(s => ({ ...s, arxiv: e.target.checked }))} /> arXiv</label>
          <label><input type="checkbox" checked={sources.openalex} onChange={e => setSources(s => ({ ...s, openalex: e.target.checked }))} /> OpenAlex</label>
          <label><input type="checkbox" checked={sources.acl_anthology} onChange={e => setSources(s => ({ ...s, acl_anthology: e.target.checked }))} /> ACL Anthology</label>
        </div>
        <button type="submit" disabled={loading}>Add</button>
        {error && <div style={{ color: 'red' }}>{error}</div>}
      </form>
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {interests.map((i) => {
          const src = i.sources_enabled ? JSON.parse(i.sources_enabled) : { arxiv: true, openalex: true, acl_anthology: true };
          const srcList = [src.arxiv ? 'arxiv' : null, src.openalex ? 'openalex' : null, src.acl_anthology ? 'acl_anthology' : null].filter(Boolean).join(', ');
          const enabled = Boolean(i.schedule_enabled);
          return (
          <li key={i.id} style={{ marginBottom: '0.5rem', borderBottom: '1px solid #eee', paddingBottom: '0.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <strong onClick={() => handleSelect(i.id)} style={{ cursor: 'pointer' }}>{i.name}</strong> — <em>{i.query}</em>
                <div style={{ fontSize: '0.85rem', color: '#666' }}>Sources: {srcList || 'none'}</div>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button onClick={() => handleRun(i.id)} disabled={running && selectedId === i.id}>Run Search</button>
                <button onClick={() => handleDelete(i.id)}>Delete</button>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.5rem', flexWrap: 'wrap' }}>
              <label style={{ fontSize: '0.9rem' }}>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => saveSchedule(i.id, e.target.checked, cronExpr || i.cron_expression || '')}
                  disabled={savingSchedule}
                />{' '}
                Run on schedule
              </label>
              <input
                style={{ width: 170, fontSize: '0.9rem' }}
                placeholder="cron, e.g. 0 9 * * *"
                value={cronExpr}
                onFocus={() => openScheduleEditor(i)}
                onChange={(e) => { setCronExpr(e.target.value); setCronError(null); }}
                onBlur={() => {
                  if (cronExpr !== (i.cron_expression ?? '') && cronExpr.trim()) {
                    saveSchedule(i.id, enabled, cronExpr);
                  }
                }}
                disabled={savingSchedule}
              />
              <button
                onClick={() => saveSchedule(i.id, enabled, cronExpr)}
                disabled={savingSchedule}
                style={{ fontSize: '0.85rem' }}
              >
                {savingSchedule ? 'Saving...' : 'Save schedule'}
              </button>
              {cronError && <span style={{ color: 'red', fontSize: '0.85rem' }}>{cronError}</span>}
              <span style={{ fontSize: '0.85rem', color: '#555' }}>
                {i.cron_expression
                  ? `Next run: ${enabled && i.next_run_at ? new Date(i.next_run_at).toLocaleString() : '—'}`
                  : 'No schedule configured'}
              </span>
            </div>
          </li>
          );
        })}
      </ul>
      {selectedId && (
        <div style={{ marginTop: '2rem' }}>
          <h2>Papers</h2>
          {runError && (
            <div style={{ color: 'red', background: '#fff0f0', border: '1px solid #f5c2c2', borderRadius: '4px', padding: '0.5rem', marginBottom: '0.5rem' }}>
              {runError}
            </div>
          )}
          {running && <div>Running search...</div>}
          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <button
              onClick={() => handleTab('papers')}
              style={{ fontWeight: tab === 'papers' ? 'bold' : 'normal' }}
            >
              Papers
            </button>
            <button
              onClick={() => handleTab('ideas')}
              style={{ fontWeight: tab === 'ideas' ? 'bold' : 'normal' }}
            >
              Ideas
            </button>
            <button
              onClick={() => handleTab('runs')}
              style={{ fontWeight: tab === 'runs' ? 'bold' : 'normal' }}
            >
              Runs
            </button>
          </div>
          {tab === 'papers' ? (
            <>
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                <input
                  aria-label="Paper keyword"
                  placeholder="Filter papers by keyword"
                  value={paperFilters.keyword}
                  onChange={(e) => updatePaperFilters({ keyword: e.target.value })}
                />
                <select
                  aria-label="Paper source"
                  value={paperFilters.source}
                  onChange={(e) => updatePaperFilters({ source: paperSourceFilter(e.target.value) })}
                >
                  <option value="all">All sources</option>
                  <option value="arxiv">arXiv</option>
                  <option value="openalex">OpenAlex</option>
                  <option value="acl_anthology">ACL Anthology</option>
                </select>
                <select
                  aria-label="Processing status"
                  value={paperFilters.status}
                  onChange={(e) => updatePaperFilters({ status: processingStatusFilter(e.target.value) })}
                >
                  <option value="all">All processing statuses</option>
                  <option value="pending">Pending</option>
                  <option value="extracted">Extracted</option>
                  <option value="analyzed">Analyzed</option>
                  <option value="failed">Failed</option>
                </select>
                <label style={{ fontSize: '0.9rem' }}>
                  <input
                    type="checkbox"
                    checked={paperFilters.includeDismissed}
                    onChange={(e) => updatePaperFilters({ includeDismissed: e.target.checked })}
                  />{' '}
                  Show dismissed
                </label>
                {(paperFilters.keyword || paperFilters.source !== 'all' || paperFilters.status !== 'all' || paperFilters.includeDismissed) && (
                  <button onClick={() => {
                    setPaperFilters(emptyPaperFilters);
                    if (selectedId) void loadPapers(selectedId, emptyPaperFilters);
                  }}>Clear filters</button>
                )}
                {triageError && <span style={{ color: 'red', fontSize: '0.85rem' }}>{triageError}</span>}
                {listError && <div role="alert" style={{ color: 'red', width: '100%' }}>{listError}</div>}
              </div>
              <ul>
                {papers.filter(p => p.interest_id === selectedId).map(p => (
                  <li key={p.id} style={{ marginBottom: '0.75rem', opacity: p.dismissed === 1 ? 0.6 : 1 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <strong style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => {
                          setSelectedPaperId(p.id);
                          loadPaperIdeas(p.id);
                        }}>{p.title}</strong>
                        <div style={{ fontSize: '0.9rem', color: '#555' }}>
                          {p.authors.join(', ')}
                          {p.published_at && <> · Published {p.published_at.slice(0, 10)}</>}
                        </div>
                        <div style={{ fontSize: '0.85rem' }}>
                          {p.pdf_url && <a href={p.pdf_url} target="_blank" rel="noopener noreferrer">PDF</a>}
                          {p.landing_url && p.pdf_url && ' | '}
                          {p.landing_url && <a href={p.landing_url} target="_blank" rel="noopener noreferrer">Landing</a>}
                        </div>
                        <NoteEditor
                          key={`note-paper-${p.id}`}
                          initialNote={p.note ?? ''}
                          onSave={(value) => saveNote('paper', p.id, value)}
                          saving={savingTriageId === `paper-${p.id}`}
                          saved={noteSavedId === `paper-${p.id}`}
                        />
                      </div>
                      <button
                        onClick={() => toggleDismissed(p)}
                        disabled={savingTriageId === `paper-${p.id}`}
                        style={triageButtonStyle}
                      >
                        {p.dismissed === 1 ? 'Restore' : 'Dismiss'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              {papers.filter(p => p.interest_id === selectedId).length === 0 && !listError && (
                <div>
                  {paperFilters.keyword || paperFilters.source !== 'all' || paperFilters.status !== 'all' || paperFilters.includeDismissed
                    ? 'No papers match the current filters.'
                    : 'No papers yet. Run a search to discover papers.'}
                </div>
              )}
              {selectedPaperId && (() => {
                const p = papers.find(pp => pp.id === selectedPaperId);
                if (!p) return null;
                return (
                  <div style={{ marginTop: '1.5rem', border: '1px solid #ddd', padding: '1rem', borderRadius: '6px' }}>
                    <h3 style={{ marginTop: 0 }}>{p.title}</h3>
                    <div style={{ fontSize: '0.9rem', color: '#555', marginBottom: '0.5rem' }}>{p.authors.join(', ')}</div>
                    {p.abstract && <p style={{ whiteSpace: 'pre-wrap', margin: '0 0 0.75rem' }}>{p.abstract}</p>}
                    <div style={{ marginBottom: '0.5rem' }}>
                      Status: <strong>{p.extraction_status ?? 'pending'}</strong>
                      {p.page_count !== null && <> | Pages: {p.page_count}</>}
                      {p.word_count !== null && <> | Words: {p.word_count}</>}
                    </div>
                    {p.extraction_error && <div style={{ color: 'red', marginBottom: '0.5rem' }}>Extraction error: {p.extraction_error}</div>}
                    <div style={{ marginBottom: '0.5rem' }}>
                      {p.extraction_status === 'failed' && (
                        <button onClick={() => handleRetryExtraction(p.id)} disabled={extracting === p.id}>
                          {extracting === p.id ? 'Retrying...' : 'Retry Extraction'}
                        </button>
                      )}
                      {p.extraction_status === 'pending' && <div>Extraction pending...</div>}
                      {p.extraction_status === null && (
                        <button onClick={() => handleRetryExtraction(p.id)} disabled={extracting === p.id}>
                          {extracting === p.id ? 'Extracting...' : 'Extract PDF'}
                        </button>
                      )}
                    </div>

                    <div style={{ borderTop: '1px solid #eee', paddingTop: '0.75rem', marginTop: '0.5rem' }}>
                      <div style={{ marginBottom: '0.5rem' }}>
                        Analysis: <strong>{p.analysis_status ?? 'pending'}</strong>
                      </div>
                      {p.analysis_status === 'failed' && p.analysis_error && (
                        <div style={{ color: 'red', background: '#fff0f0', border: '1px solid #f5c2c2', padding: '0.5rem', borderRadius: '4px', marginBottom: '0.5rem' }}>
                          {p.analysis_error}
                        </div>
                      )}
                      {(p.analysis_status === null || p.analysis_status === 'pending' || p.analysis_status === 'failed' || p.analysis_status === 'analyzed') && (
                        <button
                          onClick={() => handleAnalyze(p.id)}
                          disabled={analyzing === p.id || p.extraction_status !== 'extracted'}
                          title={p.extraction_status !== 'extracted' ? 'Extract the PDF before analyzing' : undefined}
                        >
                          {analyzing === p.id
                            ? 'Analyzing...'
                            : p.analysis_status === 'analyzed'
                              ? 'Re-analyze'
                              : p.analysis_status === 'failed'
                                ? 'Retry Analysis'
                                : 'Analyze'}
                        </button>
                      )}
                      {(p.summary || paperIdeas.length > 0) && (
                        <div style={{ marginTop: '0.75rem' }}>
                          {p.analysis_status === 'failed' && p.summary && (
                            <div style={{ color: '#555', fontSize: '0.85rem', marginBottom: '0.5rem' }}>
                              Showing the last successful analysis.
                            </div>
                          )}
                          {p.summary && (
                            <>
                              <h4 style={{ marginBottom: '0.25rem' }}>Summary</h4>
                              <p style={{ whiteSpace: 'pre-wrap', margin: '0 0 0.5rem 0' }}>{p.summary}</p>
                            </>
                          )}
                          <h4 style={{ marginBottom: '0.25rem' }}>Follow-up research gaps</h4>
                          {paperIdeas.length === 0 ? (
                            <div style={{ color: '#777' }}>No ideas stored.</div>
                          ) : (
                            <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
                              {paperIdeas.map(idea => (
                                <li key={idea.id} style={{ marginBottom: '0.5rem' }}>
                                  <strong>{idea.title}</strong>
                                  <div style={{ fontSize: '0.9rem' }}>
                                    <div><em>Gap:</em> {idea.gap_description}</div>
                                    <div><em>Follow-up angle:</em> {idea.proposed_followup}</div>
                                    {p.pdf_url && (
                                      <a href={p.pdf_url} target="_blank" rel="noopener noreferrer">View source PDF</a>
                                    )}
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>

                    <div style={{ fontSize: '0.85rem', marginTop: '0.5rem' }}>
                      {p.pdf_url && <a href={p.pdf_url} target="_blank" rel="noopener noreferrer">PDF</a>}
                      {p.landing_url && p.pdf_url && ' | '}
                      {p.landing_url && <a href={p.landing_url} target="_blank" rel="noopener noreferrer">Landing</a>}
                    </div>
                    <button style={{ marginTop: '0.5rem' }} onClick={() => setSelectedPaperId(null)}>Close</button>
                  </div>
                );
              })()}
            </>
          ) : tab === 'runs' ? (
            <div>
              {runs.length === 0 && <div>No runs yet. Run a search or wait for a scheduled run.</div>}
              {runs.length > 0 && (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #ddd', textAlign: 'left' }}>
                      <th style={{ padding: '0.25rem' }}>Started</th>
                      <th style={{ padding: '0.25rem' }}>Trigger</th>
                      <th style={{ padding: '0.25rem' }}>Status</th>
                      <th style={{ padding: '0.25rem' }}>Papers</th>
                      <th style={{ padding: '0.25rem' }}>PDFs</th>
                      <th style={{ padding: '0.25rem' }}>Analyzed</th>
                      <th style={{ padding: '0.25rem' }}>Errors</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map(r => (
                      <tr key={r.id} style={{ borderBottom: '1px solid #eee' }}>
                        <td style={{ padding: '0.25rem', whiteSpace: 'nowrap' }}>{new Date(r.started_at + 'Z').toLocaleString()}</td>
                        <td style={{ padding: '0.25rem' }}>{r.trigger}</td>
                        <td style={{ padding: '0.25rem', color: r.status === 'failed' ? '#c0392b' : r.status === 'running' ? '#b07d1e' : '#2c7a2c' }}>{r.status}</td>
                        <td style={{ padding: '0.25rem' }}>{r.papers_found}</td>
                        <td style={{ padding: '0.25rem' }}>{r.pdfs_extracted}</td>
                        <td style={{ padding: '0.25rem' }}>{r.papers_analyzed}</td>
                        <td style={{ padding: '0.25rem', maxWidth: '280px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.error_summary ?? undefined}>
                          {r.error_summary ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <div>
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                <input
                  aria-label="Idea keyword"
                  placeholder="Filter ideas by keyword"
                  value={ideaFilters.keyword}
                  onChange={(e) => updateIdeaFilters({ keyword: e.target.value })}
                />
                <label style={{ fontSize: '0.9rem' }}>
                  <input
                    type="checkbox"
                    checked={ideaFilters.starredOnly}
                    onChange={(e) => updateIdeaFilters({ starredOnly: e.target.checked })}
                  />{' '}
                  Starred only
                </label>
                {(ideaFilters.keyword || ideaFilters.starredOnly) && (
                  <button onClick={() => {
                    setIdeaFilters(emptyIdeaFilters);
                    if (selectedId) void loadIdeas(selectedId, emptyIdeaFilters);
                  }}>Clear filters</button>
                )}
                {triageError && <span style={{ color: 'red', fontSize: '0.85rem' }}>{triageError}</span>}
                {listError && <div role="alert" style={{ color: 'red', width: '100%' }}>{listError}</div>}
              </div>
              {ideas.length === 0 && !listError && (
                <div>
                  {ideaFilters.keyword || ideaFilters.starredOnly
                    ? 'No ideas match the current filters.'
                    : 'No follow-up ideas yet. Analyze a paper to generate some.'}
                </div>
              )}
              {ideas.map(idea => (
                <div key={idea.id} style={{ marginBottom: '0.75rem', border: '1px solid #ddd', borderRadius: '6px', padding: '0.75rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                    <strong>{idea.title}</strong>
                    <button
                      onClick={() => toggleStarred(idea)}
                      disabled={savingTriageId === `idea-${idea.id}`}
                      style={triageButtonStyle}
                      title={idea.starred === 1 ? 'Unstar' : 'Star this idea'}
                    >
                      {idea.starred === 1 ? '★ Starred' : '☆ Star'}
                    </button>
                  </div>
                  <div style={{ fontSize: '0.85rem', color: '#555' }}>from: {idea.paper_title}</div>
                  <div style={{ fontSize: '0.9rem' }}>
                    <div><em>Gap:</em> {idea.gap_description}</div>
                    <div><em>Follow-up angle:</em> {idea.proposed_followup}</div>
                  </div>
                  <div style={{ fontSize: '0.85rem' }}>
                    {idea.pdf_url ? (
                      <a href={idea.pdf_url} target="_blank" rel="noopener noreferrer">Source PDF</a>
                    ) : (
                      <span>No source PDF</span>
                    )}
                  </div>
                  <NoteEditor
                    key={`note-idea-${idea.id}`}
                    initialNote={idea.note ?? ''}
                    onSave={(value) => saveNote('idea', idea.id, value)}
                    saving={savingTriageId === `idea-${idea.id}`}
                    saved={noteSavedId === `idea-${idea.id}`}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
