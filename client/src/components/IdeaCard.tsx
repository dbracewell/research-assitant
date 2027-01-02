import type { ResearchIdea } from '../types';
import { NoteEditor } from './NoteEditor';

type IdeaCardProps = {
  idea: ResearchIdea;
  paperTitle?: string;
  pdfUrl?: string | null;
  onToggleStar?: (idea: ResearchIdea) => void;
  saving?: boolean;
  onSaveNote?: (value: string) => Promise<boolean>;
  noteSaving?: boolean;
  noteSaved?: boolean;
};

export function IdeaCard({
  idea,
  paperTitle,
  pdfUrl,
  onToggleStar,
  saving = false,
  onSaveNote,
  noteSaving = false,
  noteSaved = false,
}: IdeaCardProps) {
  const hasEvidence = idea.evidence_page != null
    && idea.evidence_section != null
    && idea.evidence_quote != null;
  const pdfPageUrl = pdfUrl && idea.evidence_page != null
    ? `${pdfUrl.split('#')[0]}#page=${idea.evidence_page}`
    : null;

  return (
    <article className="idea-card">
      <div className="idea-card__header">
        <h3>{idea.title}</h3>
        {onToggleStar ? (
          <button
            type="button"
            className="button button--small"
            onClick={() => onToggleStar(idea)}
            disabled={saving}
            aria-pressed={idea.starred === 1}
            aria-label={`${idea.starred === 1 ? 'Unstar' : 'Star'} idea: ${idea.title}`}
          >
            {idea.starred === 1 ? '★ Starred' : '☆ Star'}
          </button>
        ) : null}
      </div>
      {paperTitle ? <p className="idea-card__source">From: {paperTitle}</p> : null}
      <div className="idea-card__body">
        <p><strong>Gap:</strong> {idea.gap_description}</p>
        <p><strong>Follow-up angle:</strong> {idea.proposed_followup}</p>
      </div>
      {hasEvidence ? (
        <div className="idea-evidence">
          <blockquote className="idea-evidence__quote">“{idea.evidence_quote}”</blockquote>
          <p className="idea-evidence__meta">
            <strong>Section:</strong> {idea.evidence_section}
            <span aria-hidden="true"> · </span>
            <strong>Page:</strong> {idea.evidence_page}
          </p>
          {pdfPageUrl ? (
            <a
              href={pdfPageUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`View page ${idea.evidence_page} of the source PDF for ${idea.title}`}
            >
              View page {idea.evidence_page} in source PDF
            </a>
          ) : <span className="muted">Source PDF unavailable</span>}
        </div>
      ) : null}
      <div className="source-links">
        {pdfUrl ? (
          <a href={pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={`View source PDF for ${idea.title}`}>
            View source PDF
          </a>
        ) : <span className="muted">No source PDF</span>}
      </div>
      {onSaveNote ? (
        <NoteEditor
          initialNote={idea.note ?? ''}
          onSave={onSaveNote}
          saving={noteSaving}
          saved={noteSaved}
          context={idea.title}
        />
      ) : null}
    </article>
  );
}
