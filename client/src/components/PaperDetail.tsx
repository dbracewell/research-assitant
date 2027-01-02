import type { Paper, ResearchIdea } from '../types';
import { IdeaCard } from './IdeaCard';
import { NoteEditor } from './NoteEditor';
import { SourceLinks } from './SourceLinks';
import { EmptyState, ErrorState, InlineError, LoadingState } from './StatusMessage';

type PaperDetailProps = {
  paper: Paper;
  ideas: ResearchIdea[];
  ideasLoading: boolean;
  ideasLoaded: boolean;
  ideasError: string | null;
  actionError: string | null;
  triageError: string | null;
  extracting: boolean;
  analyzing: boolean;
  savingTriageId: string | null;
  noteSavedId: string | null;
  onBack: () => void;
  onRetryIdeas: () => void;
  onRetryExtraction: (paperId: number) => void;
  onAnalyze: (paperId: number) => void;
  onToggleStar: (idea: ResearchIdea) => void;
  onSavePaperNote: (value: string) => Promise<boolean>;
  onSaveIdeaNote: (value: string, id: number) => Promise<boolean>;
};

export function PaperDetail({
  paper,
  ideas,
  ideasLoading,
  ideasLoaded,
  ideasError,
  actionError,
  triageError,
  extracting,
  analyzing,
  savingTriageId,
  noteSavedId,
  onBack,
  onRetryIdeas,
  onRetryExtraction,
  onAnalyze,
  onToggleStar,
  onSavePaperNote,
  onSaveIdeaNote,
}: PaperDetailProps) {
  const extractionStatus = paper.extraction_status ?? 'pending';
  const analysisStatus = paper.analysis_status ?? 'pending';
  const canAnalyze = paper.extraction_status === 'extracted';

  return (
    <article className="paper-detail" aria-labelledby={`paper-detail-${paper.id}`}>
      <div className="detail-topline">
        <button type="button" className="button button--small" onClick={onBack} autoFocus>
          ← Back to papers
        </button>
        <span className="badge">{paper.source}</span>
      </div>
      <h2 id={`paper-detail-${paper.id}`}>{paper.title}</h2>
      <p className="paper-byline">{paper.authors.length > 0 ? paper.authors.join(', ') : 'No authors listed'}</p>
      {paper.published_at ? <p className="muted">Published {paper.published_at.slice(0, 10)}</p> : null}
      <SourceLinks paper={paper} />

      {actionError ? <InlineError message={actionError} /> : null}
      {triageError ? <InlineError message={triageError} /> : null}

      <section className="detail-section" aria-labelledby={`processing-${paper.id}`}>
        <h3 id={`processing-${paper.id}`}>Extraction and analysis</h3>
        <dl className="status-grid">
          <div>
            <dt>Extraction status</dt>
            <dd><span className="status-badge">{extractionStatus}</span></dd>
            {paper.page_count !== null ? <dd>Pages: {paper.page_count}</dd> : null}
            {paper.word_count !== null ? <dd>Words: {paper.word_count}</dd> : null}
          </div>
          <div>
            <dt>Analysis status</dt>
            <dd><span className="status-badge">{analysisStatus}</span></dd>
          </div>
        </dl>
        {paper.extraction_error ? <InlineError message={`Extraction error: ${paper.extraction_error}`} /> : null}
        {paper.analysis_error ? <InlineError message={`Analysis error: ${paper.analysis_error}`} /> : null}
        {extractionStatus === 'pending' ? <p className="state state--loading" role="status"><strong>Loading:</strong> Extraction pending…</p> : null}
        {extractionStatus === 'failed' ? (
          <button type="button" className="button" onClick={() => onRetryExtraction(paper.id)} disabled={extracting}>
            {extracting ? 'Retrying extraction…' : 'Retry extraction'}
          </button>
        ) : null}
        {paper.extraction_status === null ? (
          <button type="button" className="button" onClick={() => onRetryExtraction(paper.id)} disabled={extracting}>
            {extracting ? 'Extracting…' : 'Extract PDF'}
          </button>
        ) : null}
        {extractionStatus === 'extracted' ? (
          <button type="button" className="button" onClick={() => onRetryExtraction(paper.id)} disabled={extracting}>
            {extracting ? 'Re-extracting…' : 'Re-extract PDF'}
          </button>
        ) : null}
        {analysisStatus === 'failed' && paper.summary ? <p className="muted">Showing the last successful analysis.</p> : null}
        {analysisStatus === 'pending' ? <p className="state state--loading" role="status"><strong>Loading:</strong> Analysis pending…</p> : null}
        {paper.analysis_status === null || paper.analysis_status === 'pending' || paper.analysis_status === 'failed' || paper.analysis_status === 'analyzed' ? (
          <button
            type="button"
            className="button"
            onClick={() => onAnalyze(paper.id)}
            disabled={analyzing || !canAnalyze}
            title={!canAnalyze ? 'Extract the PDF before analyzing' : undefined}
          >
            {analyzing
              ? 'Analyzing…'
              : paper.analysis_status === 'analyzed'
                ? 'Re-analyze'
                : paper.analysis_status === 'failed'
                  ? 'Retry analysis'
                  : 'Analyze'}
          </button>
        ) : null}
      </section>

      {paper.extraction_preview ? (
        <section className="detail-section" aria-labelledby={`extraction-preview-${paper.id}`}>
          <h3 id={`extraction-preview-${paper.id}`}>Extraction preview</h3>
          <p className="muted">
            Page-by-page excerpts for extraction diagnostics. The complete PDF text stays on the server.
          </p>
          <details className="extraction-preview">
            <summary>Show page excerpts ({paper.extraction_preview.pages.length} pages)</summary>
            <ol className="extraction-preview__pages">
              {paper.extraction_preview.pages.map(page => (
                <li key={page.page}>
                  <strong>Page {page.page}</strong>
                  {page.truncated ? <span className="muted"> (excerpt; middle omitted)</span> : null}
                  <p className="pre-wrap">{page.text || 'No text extracted from this page.'}</p>
                </li>
              ))}
            </ol>
            {paper.extraction_preview.truncated ? (
              <p className="muted">Excerpts omit the middle of long pages; retry extraction if a section is missing.</p>
            ) : null}
          </details>
        </section>
      ) : null}

      <section className="detail-section" aria-labelledby={`abstract-${paper.id}`}>
        <h3 id={`abstract-${paper.id}`}>Abstract</h3>
        {paper.abstract ? <p className="pre-wrap">{paper.abstract}</p> : <EmptyState title="No abstract available" />}
      </section>

      <section className="detail-section" aria-labelledby={`summary-${paper.id}`}>
        <h3 id={`summary-${paper.id}`}>Summary</h3>
        {paper.summary ? <p className="pre-wrap">{paper.summary}</p> : <EmptyState title="No summary yet">Analyze the paper to generate a summary.</EmptyState>}
      </section>

      <section className="detail-section" aria-labelledby={`paper-ideas-${paper.id}`}>
        <h3 id={`paper-ideas-${paper.id}`}>Follow-up research gaps</h3>
        {ideasLoading && !ideasLoaded ? <LoadingState label="ideas for this paper" /> : null}
        {ideasLoading && ideasLoaded ? <LoadingState label="refreshing ideas for this paper" /> : null}
        {ideasError ? <ErrorState message={ideasError} onRetry={onRetryIdeas} retrying={ideasLoading} /> : null}
        {ideasLoaded && !ideasError && ideas.length === 0 ? <EmptyState title="No ideas stored">Analyze the paper to generate follow-up ideas.</EmptyState> : null}
        {ideasLoaded && ideas.length > 0 ? (
          <div className="idea-list">
            {ideas.map(idea => (
              <IdeaCard
                key={idea.id}
                idea={idea}
                pdfUrl={paper.pdf_url}
                onToggleStar={onToggleStar}
                saving={savingTriageId === `idea-${idea.id}`}
                onSaveNote={value => onSaveIdeaNote(value, idea.id)}
                noteSaving={savingTriageId === `idea-${idea.id}`}
                noteSaved={noteSavedId === `idea-${idea.id}`}
              />
            ))}
          </div>
        ) : null}
      </section>

      <section className="detail-section" aria-labelledby={`paper-note-${paper.id}`}>
        <h3 id={`paper-note-${paper.id}`}>Personal note</h3>
        <NoteEditor
          initialNote={paper.note ?? ''}
          onSave={onSavePaperNote}
          saving={savingTriageId === `paper-${paper.id}`}
          saved={noteSavedId === `paper-${paper.id}`}
          context={paper.title}
        />
      </section>
    </article>
  );
}
