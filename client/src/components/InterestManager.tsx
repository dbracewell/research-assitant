import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Interest, SourceSelection } from '../types';
import {
  scheduleDraftError,
  scheduleDraftFor,
  withScheduleDraft,
  withoutScheduleDraft,
  type ScheduleDrafts,
} from '../schedule-drafts';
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

function sourcesFromInterest(raw: string | undefined): SourceSelection {
  const fallback = { ...defaultSources };
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return fallback;
    return {
      arxiv: typeof parsed.arxiv === 'boolean' ? parsed.arxiv : fallback.arxiv,
      openalex: typeof parsed.openalex === 'boolean' ? parsed.openalex : fallback.openalex,
      acl_anthology: typeof parsed.acl_anthology === 'boolean' ? parsed.acl_anthology : fallback.acl_anthology,
    };
  } catch {
    return fallback;
  }
}

type EditDraft = {
  name: string;
  query: string;
  sources: SourceSelection;
};

type InterestItemProps = {
  interest: Interest;
  selected: boolean;
  running: boolean;
  runDisabled: boolean;
  draft: string;
  onDraftChange: (expression: string) => void;
  onDraftSaved: () => void;
  onSelect: (id: number) => void;
  onRun: (id: number) => void;
  onDelete: (id: number) => Promise<string | null>;
  onUpdate: (id: number, name: string, query: string, sources: SourceSelection) => Promise<string | null>;
  onSaveSchedule: (id: number, enabled: boolean, expression: string) => Promise<string | null>;
};

function InterestItem({
  interest,
  selected,
  running,
  runDisabled,
  draft,
  onDraftChange,
  onDraftSaved,
  onSelect,
  onRun,
  onDelete,
  onUpdate,
  onSaveSchedule,
}: InterestItemProps) {
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const enabled = interest.schedule_enabled;

  const saveSchedule = async (scheduleEnabled: boolean, expression: string) => {
    const validationError = scheduleDraftError({ enabled: scheduleEnabled, expression });
    if (validationError) {
      setScheduleError(validationError);
      return;
    }
    setSavingSchedule(true);
    setScheduleError(null);
    const saveError = await onSaveSchedule(interest.id, scheduleEnabled, expression.trim());
    if (saveError) {
      setScheduleError(saveError);
    } else {
      onDraftSaved();
    }
    setSavingSchedule(false);
  };

  const submitSchedule = (event: FormEvent) => {
    event.preventDefault();
    if (!savingSchedule) void saveSchedule(enabled, draft);
  };

  const startEdit = () => {
    setEditDraft({
      name: interest.name,
      query: interest.query,
      sources: sourcesFromInterest(interest.sources_enabled),
    });
    setEditError(null);
  };

  const submitEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editDraft || savingEdit) return;
    setSavingEdit(true);
    setEditError(null);
    const result = await onUpdate(interest.id, editDraft.name, editDraft.query, editDraft.sources);
    if (result) {
      setEditError(result);
    } else {
      setEditDraft(null);
    }
    setSavingEdit(false);
  };

  const confirmDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    const result = await onDelete(interest.id);
    if (result) {
      setDeleteError(result);
      setConfirmingDelete(false);
    }
    setDeleting(false);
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
          <button type="button" className="button button--small" onClick={() => onRun(interest.id)} disabled={runDisabled}>
            {running ? 'Running…' : 'Run Search'}
          </button>
          <button
            type="button"
            className="button button--small"
            onClick={startEdit}
            disabled={editDraft !== null || savingEdit}
            aria-label={`Edit ${interest.name}`}
          >
            Edit
          </button>
          <button
            type="button"
            className="button button--small button--danger"
            onClick={() => {
              setDeleteError(null);
              setConfirmingDelete(true);
            }}
            disabled={deleting}
            aria-label={`Delete ${interest.name}`}
          >
            Delete
          </button>
        </div>
      </div>

      {editDraft ? (
        <form className="interest-form interest-form--edit" onSubmit={event => void submitEdit(event)}>
          <h3>Edit interest</h3>
          <label className="field">
            <span>Name for {interest.name}</span>
            <input
              value={editDraft.name}
              onChange={event => setEditDraft(current => current ? { ...current, name: event.target.value } : current)}
              required
              disabled={savingEdit}
            />
          </label>
          <label className="field">
            <span>Query for {interest.name}</span>
            <input
              value={editDraft.query}
              onChange={event => setEditDraft(current => current ? { ...current, query: event.target.value } : current)}
              required
              disabled={savingEdit}
            />
          </label>
          <fieldset className="source-options">
            <legend>Sources for {interest.name}</legend>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={editDraft.sources.arxiv}
                onChange={event => setEditDraft(current => current ? {
                  ...current,
                  sources: { ...current.sources, arxiv: event.target.checked },
                } : current)}
                disabled={savingEdit}
              />
              <span>arXiv</span>
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={editDraft.sources.openalex}
                onChange={event => setEditDraft(current => current ? {
                  ...current,
                  sources: { ...current.sources, openalex: event.target.checked },
                } : current)}
                disabled={savingEdit}
              />
              <span>OpenAlex</span>
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={editDraft.sources.acl_anthology}
                onChange={event => setEditDraft(current => current ? {
                  ...current,
                  sources: { ...current.sources, acl_anthology: event.target.checked },
                } : current)}
                disabled={savingEdit}
              />
              <span>ACL Anthology</span>
            </label>
          </fieldset>
          <div className="button-row">
            <button type="submit" className="button button--primary button--small" disabled={savingEdit}>
              {savingEdit ? 'Saving…' : 'Save changes'}
            </button>
            <button
              type="button"
              className="button button--small"
              onClick={() => {
                setEditDraft(null);
                setEditError(null);
              }}
              disabled={savingEdit}
            >
              Cancel
            </button>
          </div>
          {editError ? <InlineError message={editError} /> : null}
        </form>
      ) : null}

      {confirmingDelete ? (
        <div className="delete-confirmation" role="group" aria-label={`Confirm deletion of ${interest.name}`}>
          <p>
            Delete <strong>{interest.name}</strong>? This permanently removes its papers, ideas, and runs.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="button button--small button--danger"
              onClick={() => void confirmDelete()}
              disabled={deleting}
            >
              {deleting ? 'Deleting…' : 'Confirm delete'}
            </button>
            <button
              type="button"
              className="button button--small"
              onClick={() => {
                setConfirmingDelete(false);
                setDeleteError(null);
              }}
              disabled={deleting}
            >
              Cancel
            </button>
          </div>
          {deleteError ? <InlineError message={deleteError} /> : null}
        </div>
      ) : null}

      <form className="schedule-form" onSubmit={submitSchedule}>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={enabled}
            onChange={event => {
              setScheduleError(null);
              void saveSchedule(event.target.checked, draft);
            }}
            disabled={savingSchedule}
          />
          <span>Run on schedule</span>
        </label>
        <label className="field schedule-field">
          <span>Cron expression for {interest.name}</span>
          <input
            value={draft}
            placeholder="cron, e.g. 0 9 * * *"
            onChange={event => {
              onDraftChange(event.target.value);
              setScheduleError(null);
            }}
            onBlur={event => {
              if (event.relatedTarget instanceof Node && event.currentTarget.form?.contains(event.relatedTarget)) return;
              if (draft !== (interest.cron_expression ?? '') && !savingSchedule) {
                void saveSchedule(enabled, draft);
              }
            }}
            disabled={savingSchedule}
          />
        </label>
        <button type="submit" className="button button--small" disabled={savingSchedule}>
          {savingSchedule ? 'Saving…' : 'Save schedule'}
        </button>
        <p className="schedule-meta">
          {interest.cron_expression
            ? `Next run: ${enabled && interest.next_run_at ? new Date(interest.next_run_at).toLocaleString() : '—'}`
            : 'No schedule configured'}
        </p>
        {scheduleError ? <InlineError message={scheduleError} /> : null}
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
  runDisabled: boolean;
  onRetry: () => void;
  onSelect: (id: number) => void;
  onRun: (id: number) => void;
  onDelete: (id: number) => Promise<string | null>;
  onAdd: (name: string, query: string, sources: SourceSelection) => Promise<string | null>;
  onUpdate: (id: number, name: string, query: string, sources: SourceSelection) => Promise<string | null>;
  onSaveSchedule: (id: number, enabled: boolean, expression: string) => Promise<string | null>;
};

export function InterestManager({
  interests,
  selectedId,
  loading,
  loaded,
  error,
  runningId,
  runDisabled,
  onRetry,
  onSelect,
  onRun,
  onDelete,
  onAdd,
  onUpdate,
  onSaveSchedule,
}: InterestManagerProps) {
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [sources, setSources] = useState<SourceSelection>(defaultSources);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [scheduleDrafts, setScheduleDrafts] = useState<ScheduleDrafts>({});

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
                runDisabled={runDisabled}
                draft={scheduleDraftFor({ drafts: scheduleDrafts, interest })}
                onDraftChange={expression => setScheduleDrafts(current => withScheduleDraft({
                  drafts: current,
                  id: interest.id,
                  expression,
                }))}
                onDraftSaved={() => setScheduleDrafts(current => withoutScheduleDraft({
                  drafts: current,
                  id: interest.id,
                }))}
                onSelect={onSelect}
                onRun={onRun}
                onDelete={onDelete}
                onUpdate={onUpdate}
                onSaveSchedule={onSaveSchedule}
              />
            ))}
          </ul>
        </nav>
      ) : null}
    </section>
  );
}
