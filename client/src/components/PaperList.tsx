import type { Paper, PaperFilters } from '../types';
import { paperSourceFilter, processingStatusFilter } from '../types';
import { NoteEditor } from './NoteEditor';
import { SourceLinks } from './SourceLinks';
import { EmptyState, ErrorState, InlineError, LoadingState } from './StatusMessage';

type PaperListProps = {
  papers: Paper[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  filters: PaperFilters;
  triageError: string | null;
  savingTriageId: string | null;
  noteSavedId: string | null;
  onRetry: () => void;
  onFiltersChange: (patch: Partial<PaperFilters>) => void;
  onClearFilters: () => void;
  onOpenPaper: (paper: Paper) => void;
  onToggleDismissed: (paper: Paper) => void;
  onSaveNote: (value: string, id: number) => Promise<boolean>;
};

export function PaperList({
  papers,
  loading,
  loaded,
  error,
  filters,
  triageError,
  savingTriageId,
  noteSavedId,
  onRetry,
  onFiltersChange,
  onClearFilters,
  onOpenPaper,
  onToggleDismissed,
  onSaveNote,
}: PaperListProps) {
  const filtersActive = Boolean(
    filters.keyword || filters.source !== 'all' || filters.status !== 'all' || filters.includeDismissed,
  );

  return (
    <div className="view-content">
      <div className="filter-bar" role="group" aria-label="Paper filters">
        <label className="field">
          <span>Keyword</span>
          <input
            id="paper-keyword-filter"
            aria-label="Paper keyword"
            placeholder="Filter papers by keyword"
            value={filters.keyword}
            onChange={event => onFiltersChange({ keyword: event.target.value })}
          />
        </label>
        <label className="field">
          <span>Source</span>
          <select
            aria-label="Paper source"
            value={filters.source}
            onChange={event => onFiltersChange({ source: paperSourceFilter(event.target.value) })}
          >
            <option value="all">All sources</option>
            <option value="arxiv">arXiv</option>
            <option value="openalex">OpenAlex</option>
            <option value="acl_anthology">ACL Anthology</option>
          </select>
        </label>
        <label className="field">
          <span>Processing status</span>
          <select
            aria-label="Processing status"
            value={filters.status}
            onChange={event => onFiltersChange({ status: processingStatusFilter(event.target.value) })}
          >
            <option value="all">All processing statuses</option>
            <option value="pending">Pending</option>
            <option value="extracted">Extracted</option>
            <option value="analyzed">Analyzed</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <label className="checkbox-label">
          <input type="checkbox" checked={filters.includeDismissed} onChange={event => onFiltersChange({ includeDismissed: event.target.checked })} />
          <span>Show dismissed</span>
        </label>
        {filtersActive ? <button type="button" className="button button--small" onClick={onClearFilters}>Clear filters</button> : null}
      </div>
      {triageError ? <InlineError message={triageError} /> : null}
      {loading && !loaded ? <LoadingState label="papers" /> : null}
      {loading && loaded ? <LoadingState label="refreshing papers" /> : null}
      {error ? <ErrorState message={error} onRetry={onRetry} retrying={loading} /> : null}
      {loaded && !error && papers.length === 0 ? (
        <EmptyState title={filtersActive ? 'No papers match the current filters' : 'No papers yet'}>
          {filtersActive ? 'Clear the filters to see all papers.' : 'Run a search to discover papers.'}
        </EmptyState>
      ) : null}
      {loaded && papers.length > 0 ? (
        <ul className="paper-list">
          {papers.map(paper => (
            <li key={paper.id} className={`paper-card${paper.dismissed === 1 ? ' paper-card--dismissed' : ''}`}>
              <div className="paper-card__header">
                <div className="paper-card__identity">
                  <div className="paper-card__title-row">
                    <h3>
                      <button id={`paper-trigger-${paper.id}`} type="button" className="paper-title-button" onClick={() => onOpenPaper(paper)}>
                        {paper.title}
                      </button>
                    </h3>
                    {paper.dismissed === 1 ? <span className="badge">Dismissed</span> : null}
                  </div>
                  <p className="paper-byline">
                    {paper.authors.length > 0 ? paper.authors.join(', ') : 'No authors listed'}
                    {paper.published_at ? ` · Published ${paper.published_at.slice(0, 10)}` : ''}
                  </p>
                  <p className="paper-source">Source: {paper.source}</p>
                  <SourceLinks paper={paper} />
                </div>
                <button
                  type="button"
                  className="button button--small"
                  onClick={() => onToggleDismissed(paper)}
                  disabled={savingTriageId === `paper-${paper.id}`}
                  aria-pressed={paper.dismissed === 1}
                >
                  {paper.dismissed === 1 ? 'Restore' : 'Dismiss'}
                </button>
              </div>
              <NoteEditor
                initialNote={paper.note ?? ''}
                onSave={value => onSaveNote(value, paper.id)}
                saving={savingTriageId === `paper-${paper.id}`}
                saved={noteSavedId === `paper-${paper.id}`}
                context={paper.title}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
