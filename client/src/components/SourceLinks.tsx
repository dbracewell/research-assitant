import type { Paper } from '../types';

export function SourceLinks({ paper }: { paper: Paper }) {
  return (
    <nav className="source-links" aria-label="Paper source links">
      {paper.pdf_url ? (
        <a href={paper.pdf_url} target="_blank" rel="noopener noreferrer" aria-label={`Open PDF for ${paper.title}`}>
          PDF
        </a>
      ) : null}
      {paper.landing_url ? (
        <a href={paper.landing_url} target="_blank" rel="noopener noreferrer" aria-label={`Open landing page for ${paper.title}`}>
          Landing page
        </a>
      ) : null}
      {!paper.pdf_url && !paper.landing_url ? <span className="muted">No source links available.</span> : null}
    </nav>
  );
}
