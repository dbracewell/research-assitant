import type { IdeaFilters, IdeaWithPaper } from '../types';
import { IdeaCard } from './IdeaCard';
import { EmptyState, ErrorState, InlineError, LoadingState } from './StatusMessage';

type IdeaListProps = {
  ideas: IdeaWithPaper[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  filters: IdeaFilters;
  triageError: string | null;
  savingTriageId: string | null;
  noteSavedId: string | null;
  onRetry: () => void;
  onFiltersChange: (patch: Partial<IdeaFilters>) => void;
  onClearFilters: () => void;
  onToggleStar: (idea: IdeaWithPaper) => void;
  onSaveNote: (value: string, id: number) => Promise<boolean>;
};

export function IdeaList({
  ideas,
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
  onToggleStar,
  onSaveNote,
}: IdeaListProps) {
  const filtersActive = Boolean(filters.keyword || filters.starredOnly);

  return (
    <div className="view-content">
      <div className="filter-bar" role="group" aria-label="Idea filters">
        <label className="field">
          <span>Keyword</span>
          <input
            aria-label="Idea keyword"
            placeholder="Filter ideas by keyword"
            value={filters.keyword}
            onChange={event => onFiltersChange({ keyword: event.target.value })}
          />
        </label>
        <label className="checkbox-label">
          <input type="checkbox" checked={filters.starredOnly} onChange={event => onFiltersChange({ starredOnly: event.target.checked })} />
          <span>Starred only</span>
        </label>
        {filtersActive ? <button type="button" className="button button--small" onClick={onClearFilters}>Clear filters</button> : null}
      </div>
      {triageError ? <InlineError message={triageError} /> : null}
      {loading && !loaded ? <LoadingState label="follow-up ideas" /> : null}
      {loading && loaded ? <LoadingState label="refreshing follow-up ideas" /> : null}
      {error ? <ErrorState message={error} onRetry={onRetry} retrying={loading} /> : null}
      {loaded && !error && ideas.length === 0 ? (
        <EmptyState title={filtersActive ? 'No ideas match the current filters' : 'No follow-up ideas yet'}>
          {filtersActive ? 'Clear the filters to see all ideas.' : 'Analyze a paper to generate some.'}
        </EmptyState>
      ) : null}
      {loaded && ideas.length > 0 ? (
        <div className="idea-list">
          {ideas.map(idea => (
            <IdeaCard
              key={idea.id}
              idea={idea}
              paperTitle={idea.paper_title}
              pdfUrl={idea.pdf_url}
              onToggleStar={() => onToggleStar(idea)}
              saving={savingTriageId === `idea-${idea.id}`}
              onSaveNote={value => onSaveNote(value, idea.id)}
              noteSaving={savingTriageId === `idea-${idea.id}`}
              noteSaved={noteSavedId === `idea-${idea.id}`}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
