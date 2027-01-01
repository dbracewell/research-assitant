import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Interest, SourceSelection } from '../types';
import { EmptyState, ErrorState, InlineError, LoadingState } from './StatusMessage';

const defaultSources: SourceSelection = { arxiv: true, openalex: true, acl_anthology: true };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function enabledSourceNames(raw: string | undefined): string {
  if (!raw) return 'arXiv, OpenAlex, ACL Anthology';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return 'none';
    const names = [
      parsed.arxiv === true ? 'arXiv' : null,
      parsed.openalex === true ? 'OpenAlex' : null,
      parsed.acl_anthology === true ? 'ACL Anthology' : null,
    ].filter((name): name is string => name !== null);
    return names.length > 0 ? names.join(', ') : 'none';
  } catch {
    return 'none';
  }
}

type InterestItemProps = {
  interest: Interest;
  selected: boolean;
  running: boolean;
  onSelect: (id: number) => void;
  onRun: (id: number) => void;
  onDelete: (id: number) => Promise<string | null>;
  onSaveSchedule: (id: number, enabled: boolean, expression: string) => Promise<string | null>;
};

function InterestItem({
  interest,
  selected,
  running,
  onSelect,
  onRun,
  onDelete,
  onSaveSchedule,
}: InterestItemProps) {
  const [draft, setDraft] = useState(interest.cron_expression ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = interest.schedule_enabled;

  useEffect(() => {
    setDraft(interest.cron_expression ?? '');
  }, [interest.cron_expression]);

  const saveSchedule = async (scheduleEnabled: boolean, expression: string) => {
    setSaving(true);
    setError(null);
    const saveError = await onSaveSchedule(interest.id, scheduleEnabled, expression);
    if (saveError) setError(saveError);
    setSaving(false);
  };

  const submitSchedule = (event: FormEvent) => {
    event.preventDefault();
    if (!saving) void saveSchedule(enabled, draft);
  };

  return (
    <li className={`interest-card${selected ? ' interest-card--selected' : ''}`}>
      <div className="interest-card__header">
        <div className="interest-card__identity">
          <div className="interest-card__title-row">
            <button
              type="button"
              className="interest-select"
              onClick={() => onSelect(interest.id)}
              aria-current={selected ? 'true' : undefined}
            >
              {interest.name}
            </button>
            {selected ? <span className="badge">Current interest</span> : null}
          </div>
          <p className="interest-query">{interest.query}</p>
          <p className="interest-sources">Sources: {enabledSourceNames(interest.sources_enabled)}</p>
        </div>
        <div className="button-row interest-card__actions">
          <button type="button" className="button button--small" onClick={() => onRun(interest.id)} disabled={running}>
            {running ? 'Running…' : 'Run Search'}
          </button>
          <button
            type="button"
            className="button button--small button--danger"
            onClick={() => {
              setError(null);
              void onDelete(interest.id).then(deleteError => {
                if (deleteError) setError(deleteError);
              });
            }}
            aria-label={`Delete ${interest.name}`}
          >
            Delete
          </button>
        </div>
      </div>

      <form className="schedule-form" onSubmit={submitSchedule}>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={enabled}
            onChange={event => {
              setError(null);
              void saveSchedule(event.target.checked, draft || interest.cron_expression || '');
            }}
            disabled={saving}
          />
          <span>Run on schedule</span>
        </label>
        <label className="field schedule-field">
          <span>Cron expression for {interest.name}</span>
          <input
            value={draft}
            placeholder="cron, e.g. 0 9 * * *"
            onChange={event => {
              setDraft(event.target.value);
              setError(null);
            }}
            onBlur={event => {
              if (event.relatedTarget instanceof Node && event.currentTarget.form?.contains(event.relatedTarget)) return;
              if (draft !== (interest.cron_expression ?? '') && draft.trim() && !saving) {
                void saveSchedule(enabled, draft);
              }
            }}
            disabled={saving}
          />
        </label>
        <button type="submit" className="button button--small" disabled={saving}>
          {saving ? 'Saving…' : 'Save schedule'}
        </button>
        <p className="schedule-meta">
          {interest.cron_expression
            ? `Next run: ${enabled && interest.next_run_at ? new Date(interest.next_run_at).toLocaleString() : '—'}`
            : 'No schedule configured'}
        </p>
        {error ? <InlineError message={error} /> : null}
      </form>
    </li>
  );
}

type InterestManagerProps = {
  interests: Interest[];
  selectedId: number | null;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  runningId: number | null;
  onRetry: () => void;
  onSelect: (id: number) => void;
  onRun: (id: number) => void;
  onDelete: (id: number) => Promise<string | null>;
  onAdd: (name: string, query: string, sources: SourceSelection) => Promise<string | null>;
  onSaveSchedule: (id: number, enabled: boolean, expression: string) => Promise<string | null>;
};

export function InterestManager({
  interests,
  selectedId,
  loading,
  loaded,
  error,
  runningId,
  onRetry,
  onSelect,
  onRun,
  onDelete,
  onAdd,
  onSaveSchedule,
}: InterestManagerProps) {
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [sources, setSources] = useState<SourceSelection>(defaultSources);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setAdding(true);
    setAddError(null);
    const result = await onAdd(name, query, sources);
    if (result) {
      setAddError(result);
    } else {
      setName('');
      setQuery('');
      setSources(defaultSources);
    }
    setAdding(false);
  };

  return (
    <section className="interest-panel" aria-labelledby="interests-heading">
      <div className="section-heading">
        <h2 id="interests-heading">Research interests</h2>
        <p>Choose an interest to explore its papers, ideas, and runs.</p>
      </div>

      <form className="interest-form" onSubmit={event => void submit(event)}>
        <h3>Add an interest</h3>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={event => setName(event.target.value)} required />
        </label>
        <label className="field">
          <span>Query</span>
          <input value={query} onChange={event => setQuery(event.target.value)} required />
        </label>
        <fieldset className="source-options">
          <legend>Sources</legend>
          <label className="checkbox-label">
            <input type="checkbox" checked={sources.arxiv} onChange={event => setSources(current => ({ ...current, arxiv: event.target.checked }))} />
            <span>arXiv</span>
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={sources.openalex} onChange={event => setSources(current => ({ ...current, openalex: event.target.checked }))} />
            <span>OpenAlex</span>
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={sources.acl_anthology} onChange={event => setSources(current => ({ ...current, acl_anthology: event.target.checked }))} />
            <span>ACL Anthology</span>
          </label>
        </fieldset>
        <button type="submit" className="button button--primary" disabled={adding}>
          {adding ? 'Adding…' : 'Add interest'}
        </button>
        {addError ? <InlineError message={addError} /> : null}
      </form>

      {loading && !loaded ? <LoadingState label="research interests" /> : null}
      {error ? <ErrorState message={error} onRetry={onRetry} retrying={loading} /> : null}
      {loaded && !error && interests.length === 0 ? (
        <EmptyState title="No research interests yet">Add your first interest above.</EmptyState>
      ) : null}
      {interests.length > 0 ? (
        <nav aria-label="Research interests">
          <ul className="interest-list">
            {interests.map(interest => (
              <InterestItem
                key={interest.id}
                interest={interest}
                selected={selectedId === interest.id}
                running={runningId === interest.id}
                onSelect={onSelect}
                onRun={onRun}
                onDelete={onDelete}
                onSaveSchedule={onSaveSchedule}
              />
            ))}
          </ul>
        </nav>
      ) : null}
    </section>
  );
}
