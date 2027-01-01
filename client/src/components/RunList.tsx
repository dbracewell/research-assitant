import type { Run } from '../types';
import { EmptyState, ErrorState, LoadingState } from './StatusMessage';

function formatRunDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value.includes('T') ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function RunList({
  runs,
  loading,
  loaded,
  error,
  onRetry,
}: {
  runs: Run[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <div className="view-content">
      {loading && !loaded ? <LoadingState label="search runs" /> : null}
      {loading && loaded ? <LoadingState label="refreshing search runs" /> : null}
      {error ? <ErrorState message={error} onRetry={onRetry} retrying={loading} /> : null}
      {loaded && !error && runs.length === 0 ? (
        <EmptyState title="No runs yet">Run a search or wait for a scheduled run.</EmptyState>
      ) : null}
      {loaded && runs.length > 0 ? (
        <div className="run-list">
          {runs.map(run => (
            <article className="run-card" key={run.id}>
              <div className="run-card__header">
                <h3>Run #{run.id} <span className="muted">· {run.trigger}</span></h3>
                <span className={`status-badge status-badge--${run.status}`}>{run.status}</span>
              </div>
              <dl className="run-metrics">
                <div><dt>Started</dt><dd><time dateTime={run.started_at}>{formatRunDate(run.started_at)}</time></dd></div>
                <div><dt>Finished</dt><dd>{formatRunDate(run.finished_at)}</dd></div>
                <div><dt>Papers found</dt><dd>{run.papers_found}</dd></div>
                <div><dt>PDFs extracted</dt><dd>{run.pdfs_extracted}</dd></div>
                <div><dt>Papers analyzed</dt><dd>{run.papers_analyzed}</dd></div>
              </dl>
              {run.error_summary ? <p className="inline-error"><strong>Error:</strong> {run.error_summary}</p> : <p className="run-success">No errors reported.</p>}
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}
