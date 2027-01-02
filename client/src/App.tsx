import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage, requestJson, responseError } from './api';
import {
  analysisResultSchema,
  emptyIdeaFilters,
  emptyPaperFilters,
  extractionResultSchema,
  ideaListSchema,
  interestListSchema,
  interestSchema,
  paperIdeaListSchema,
  paperListSchema,
  paperSchema,
  researchIdeaSchema,
  runListSchema,
  runSchema,
  runStartSchema,
} from './types';
import type {
  IdeaFilters,
  IdeaWithPaper,
  Interest,
  Paper,
  PaperFilters,
  ResearchIdea,
  Run,
  SourceSelection,
  WorkspaceTab,
} from './types';
import { InterestManager } from './components/InterestManager';
import { IdeaList } from './components/IdeaList';
import { PaperDetail } from './components/PaperDetail';
import { PaperList } from './components/PaperList';
import { RunCard, RunList } from './components/RunList';
import { EmptyState, InlineError, LoadingState, SuccessState } from './components/StatusMessage';
import { WorkspaceTabs } from './components/WorkspaceTabs';
import './styles.css';

export default function App() {
  const [interests, setInterests] = useState<Interest[]>([]);
  const [interestsLoading, setInterestsLoading] = useState(true);
  const [interestsLoaded, setInterestsLoaded] = useState(false);
  const [interestsError, setInterestsError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedPaperId, setSelectedPaperId] = useState<number | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>('papers');

  const [papers, setPapers] = useState<Paper[]>([]);
  const [papersLoading, setPapersLoading] = useState(false);
  const [papersLoadedFor, setPapersLoadedFor] = useState<number | null>(null);
  const [papersError, setPapersError] = useState<string | null>(null);
  const [paperFilters, setPaperFilters] = useState<PaperFilters>(emptyPaperFilters);

  const [ideas, setIdeas] = useState<IdeaWithPaper[]>([]);
  const [ideasLoading, setIdeasLoading] = useState(false);
  const [ideasLoadedFor, setIdeasLoadedFor] = useState<number | null>(null);
  const [ideasError, setIdeasError] = useState<string | null>(null);
  const [ideaFilters, setIdeaFilters] = useState<IdeaFilters>(emptyIdeaFilters);

  const [paperIdeas, setPaperIdeas] = useState<ResearchIdea[]>([]);
  const [paperIdeasLoading, setPaperIdeasLoading] = useState(false);
  const [paperIdeasLoadedFor, setPaperIdeasLoadedFor] = useState<number | null>(null);
  const [paperIdeasError, setPaperIdeasError] = useState<string | null>(null);

  const [runs, setRuns] = useState<Run[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsLoadedFor, setRunsLoadedFor] = useState<number | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);

  const [runningId, setRunningId] = useState<number | null>(null);
  const [activeRunRequest, setActiveRunRequest] = useState<{ interestId: number; runId: number } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [runNotice, setRunNotice] = useState<string | null>(null);
  const [extractingId, setExtractingId] = useState<number | null>(null);
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [triageError, setTriageError] = useState<string | null>(null);
  const [savingTriageId, setSavingTriageId] = useState<string | null>(null);
  const [noteSavedId, setNoteSavedId] = useState<string | null>(null);

  const interestsRequestRef = useRef(0);
  const papersRequestRef = useRef(0);
  const ideasRequestRef = useRef(0);
  const paperIdeasRequestRef = useRef(0);
  const runsRequestRef = useRef(0);
  const paperFiltersRef = useRef(paperFilters);
  paperFiltersRef.current = paperFilters;

  const loadInterests = useCallback(async () => {
    const requestId = ++interestsRequestRef.current;
    setInterestsLoading(true);
    setInterestsError(null);
    try {
      const data = await requestJson({
        url: '/api/interests',
        schema: interestListSchema,
        fallback: 'Could not load research interests',
        networkMessage: 'Network error while loading research interests.',
      });
      if (requestId !== interestsRequestRef.current) return;
      setInterests(data);
      setInterestsLoaded(true);
    } catch (cause) {
      if (requestId === interestsRequestRef.current) {
        setInterestsError(errorMessage(cause, 'Could not load research interests.'));
      }
    } finally {
      if (requestId === interestsRequestRef.current) setInterestsLoading(false);
    }
  }, []);

  const loadPapers = useCallback(async (
    interestId: number,
    filters: PaperFilters,
    options: { silent?: boolean } = {},
  ) => {
    const requestId = ++papersRequestRef.current;
    const params = new URLSearchParams({ interestId: String(interestId) });
    if (filters.keyword.trim()) params.set('keyword', filters.keyword.trim());
    if (filters.source !== 'all') params.set('source', filters.source);
    if (filters.status !== 'all') params.set('status', filters.status);
    if (filters.includeDismissed) params.set('includeDismissed', 'true');
    if (!options.silent) {
      setPapersLoading(true);
      setPapersError(null);
    }
    try {
      const data = await requestJson({
        url: `/api/papers?${params.toString()}`,
        schema: paperListSchema,
        fallback: 'Could not load papers',
        networkMessage: 'Network error while loading papers. Your current filters and selection are unchanged.',
      });
      if (requestId !== papersRequestRef.current) return;
      setPapers(data);
      setPapersLoadedFor(interestId);
    } catch (cause) {
      if (requestId === papersRequestRef.current) {
        setPapersError(errorMessage(cause, 'Could not load papers.'));
      }
    } finally {
      if (!options.silent && requestId === papersRequestRef.current) setPapersLoading(false);
    }
  }, []);

  const loadIdeas = useCallback(async (interestId: number, filters: IdeaFilters) => {
    const requestId = ++ideasRequestRef.current;
    const params = new URLSearchParams({ interestId: String(interestId) });
    if (filters.keyword.trim()) params.set('keyword', filters.keyword.trim());
    if (filters.starredOnly) params.set('starredOnly', 'true');
    setIdeasLoading(true);
    setIdeasError(null);
    try {
      const data = await requestJson({
        url: `/api/ideas?${params.toString()}`,
        schema: ideaListSchema,
        fallback: 'Could not load ideas',
        networkMessage: 'Network error while loading ideas. Your current filters are unchanged.',
      });
      if (requestId !== ideasRequestRef.current) return;
      setIdeas(data);
      setIdeasLoadedFor(interestId);
    } catch (cause) {
      if (requestId === ideasRequestRef.current) {
        setIdeasError(errorMessage(cause, 'Could not load ideas.'));
      }
    } finally {
      if (requestId === ideasRequestRef.current) setIdeasLoading(false);
    }
  }, []);

  const loadPaperIdeas = useCallback(async (paperId: number) => {
    const requestId = ++paperIdeasRequestRef.current;
    setPaperIdeasLoading(true);
    setPaperIdeasError(null);
    try {
      const data = await requestJson({
        url: `/api/papers/${paperId}/ideas`,
        schema: paperIdeaListSchema,
        fallback: 'Could not load ideas for this paper',
        networkMessage: 'Network error while loading paper ideas. Your paper and note are unchanged.',
      });
      if (requestId !== paperIdeasRequestRef.current) return;
      setPaperIdeas(data);
      setPaperIdeasLoadedFor(paperId);
    } catch (cause) {
      if (requestId === paperIdeasRequestRef.current) {
        setPaperIdeasError(errorMessage(cause, 'Could not load ideas for this paper.'));
      }
    } finally {
      if (requestId === paperIdeasRequestRef.current) setPaperIdeasLoading(false);
    }
  }, []);

  const loadRuns = useCallback(async (interestId: number) => {
    const requestId = ++runsRequestRef.current;
    setRunsLoading(true);
    setRunsError(null);
    try {
      const data = await requestJson({
        url: `/api/runs?interestId=${interestId}`,
        schema: runListSchema,
        fallback: 'Could not load runs',
        networkMessage: 'Network error while loading runs. Your current view is unchanged.',
      });
      if (requestId !== runsRequestRef.current) return;
      setRuns(data);
      setRunsLoadedFor(interestId);
    } catch (cause) {
      if (requestId === runsRequestRef.current) {
        setRunsError(errorMessage(cause, 'Could not load runs.'));
      }
    } finally {
      if (requestId === runsRequestRef.current) setRunsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!activeRunRequest) return;
    const { interestId, runId } = activeRunRequest;
    let cancelled = false;
    let timer: number | null = null;

    const scheduleNextPoll = () => {
      if (cancelled) return;
      timer = window.setTimeout(() => void poll(), 1000);
    };

    async function poll() {
      try {
        const run = await requestJson({
          url: `/api/runs/${runId}`,
          schema: runSchema,
          fallback: 'Could not load run progress',
          networkMessage: 'Network error while loading run progress. Retrying…',
        });
        if (cancelled) return;

        const isSelected = selectedId === interestId;
        if (isSelected) {
          // Invalidate any older list request before merging the fresh run.
          runsRequestRef.current++;
          setRunsLoading(false);
          setRuns(current => [run, ...current.filter(item => item.id !== run.id)]);
          setRunsLoadedFor(interestId);
          setRunsError(null);
          await loadPapers(interestId, paperFiltersRef.current, { silent: true });
          if (cancelled) return;
        }

        if (run.status === 'running') {
          scheduleNextPoll();
          return;
        }

        // Keep watching even if the user opens another interest. This clears
        // the running state and lets the run history show the final result.
        setActiveRunRequest(null);
        setRunningId(current => current === interestId ? null : current);
        if (!isSelected) return;

        const warnings = run.warnings.map(warning => `${warning.source}: ${warning.error}`).join('; ');
        if (run.status === 'failed') {
          setRunNotice(null);
          const failure = `Run #${run.id} failed: ${run.error_summary ?? 'Unknown error'}`;
          setRunError(warnings ? `${failure} Source warnings: ${warnings}` : failure);
        } else {
          setRunNotice(`Run #${run.id} completed: ${run.papers_found} discovered, ${run.pdfs_extracted} extracted, ${run.papers_analyzed} analyzed.`);
          setRunError(warnings ? `Source warnings: ${warnings}` : null);
        }
      } catch (cause) {
        if (cancelled) return;
        if (selectedId === interestId) {
          setRunsError(errorMessage(cause, 'Could not load run progress.'));
        }
        scheduleNextPoll();
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [activeRunRequest, selectedId, loadPapers]);

  useEffect(() => {
    void loadInterests();
  }, [loadInterests]);

  const clearWorkspace = () => {
    setSelectedId(null);
    setSelectedPaperId(null);
    setPapers([]);
    setPapersLoadedFor(null);
    setPapersError(null);
    setIdeas([]);
    setIdeasLoadedFor(null);
    setIdeasError(null);
    setPaperIdeas([]);
    setPaperIdeasLoadedFor(null);
    setPaperIdeasError(null);
    setRuns([]);
    setRunsLoadedFor(null);
    setRunsError(null);
    setActiveRunRequest(null);
    setRunningId(null);
    setRunError(null);
    setRunNotice(null);
    setActionError(null);
    setTriageError(null);
  };

  const handleSelect = (id: number) => {
    setSelectedId(id);
    setSelectedPaperId(null);
    setPaperFilters(emptyPaperFilters);
    setIdeaFilters(emptyIdeaFilters);
    setTab('papers');
    setRunError(null);
    setRunNotice(null);
    setActionError(null);
    setTriageError(null);
    setPapers([]);
    setPapersLoadedFor(null);
    setPapersError(null);
    setIdeas([]);
    setIdeasLoadedFor(null);
    setIdeasError(null);
    setPaperIdeas([]);
    setPaperIdeasLoadedFor(null);
    setPaperIdeasError(null);
    setRuns([]);
    setRunsLoadedFor(null);
    setRunsError(null);
    void loadPapers(id, emptyPaperFilters);
  };

  const handleTab = (next: WorkspaceTab) => {
    setTab(next);
    setTriageError(null);
    setActionError(null);
    if (next === 'ideas' && selectedId !== null) void loadIdeas(selectedId, ideaFilters);
    if (next === 'runs' && selectedId !== null) void loadRuns(selectedId);
  };

  const updatePaperFilters = (patch: Partial<PaperFilters>) => {
    const next = { ...paperFilters, ...patch };
    setPaperFilters(next);
    if (selectedId !== null) void loadPapers(selectedId, next);
  };

  const clearPaperFilters = () => {
    setPaperFilters(emptyPaperFilters);
    if (selectedId !== null) void loadPapers(selectedId, emptyPaperFilters);
  };

  const updateIdeaFilters = (patch: Partial<IdeaFilters>) => {
    const next = { ...ideaFilters, ...patch };
    setIdeaFilters(next);
    if (selectedId !== null) void loadIdeas(selectedId, next);
  };

  const clearIdeaFilters = () => {
    setIdeaFilters(emptyIdeaFilters);
    if (selectedId !== null) void loadIdeas(selectedId, emptyIdeaFilters);
  };

  const handleAdd = async (name: string, query: string, sources: SourceSelection): Promise<string | null> => {
    try {
      await requestJson({
        url: '/api/interests',
        schema: interestSchema,
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, query, sources }),
        },
        fallback: 'Could not add the interest',
      });
      await loadInterests();
      return null;
    } catch (cause) {
      return errorMessage(cause, 'Could not add the interest.');
    }
  };

  const handleUpdateInterest = async (
    id: number,
    name: string,
    query: string,
    sources: SourceSelection,
  ): Promise<string | null> => {
    try {
      const updated = await requestJson({
        url: `/api/interests/${id}`,
        schema: interestSchema,
        init: {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, query, sources }),
        },
        fallback: 'Could not update the interest',
      });
      setInterests(current => current.map(item => item.id === updated.id ? {
        ...item,
        name: updated.name,
        query: updated.query,
        sources_enabled: updated.sources_enabled,
      } : item));
      return null;
    } catch (cause) {
      return errorMessage(cause, 'Could not update the interest.');
    }
  };

  const handleDelete = async (id: number): Promise<string | null> => {
    try {
      const res = await fetch(`/api/interests/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await responseError(res, 'Could not delete the interest'));
      if (selectedId === id) clearWorkspace();
      await loadInterests();
      return null;
    } catch (cause) {
      return errorMessage(cause, 'Could not delete the interest.');
    }
  };

  const handleSaveSchedule = async (id: number, enabled: boolean, expression: string): Promise<string | null> => {
    const body: Record<string, unknown> = { schedule_enabled: enabled };
    if (expression.trim()) body.cron_expression = expression.trim();
    try {
      const updated = await requestJson({
        url: `/api/interests/${id}`,
        schema: interestSchema,
        init: {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        fallback: 'Could not save the schedule',
      });
      setInterests(current => current.map(item => item.id === updated.id ? {
        ...item,
        cron_expression: updated.cron_expression,
        schedule_enabled: updated.schedule_enabled,
        next_run_at: updated.next_run_at,
      } : item));
      if (selectedId === id) await loadRuns(id);
      return null;
    } catch (cause) {
      return errorMessage(cause, 'Could not save the schedule.');
    }
  };

  const handleRun = async (id: number) => {
    if (activeRunRequest) {
      setRunError(`Run #${activeRunRequest.runId} is still running. Wait for it to finish before starting another run.`);
      return;
    }

    const changingInterest = selectedId !== id;
    setSelectedId(id);
    setSelectedPaperId(null);
    setPaperFilters(emptyPaperFilters);
    setIdeaFilters(emptyIdeaFilters);
    setTab('papers');
    setRunError(null);
    setRunNotice(null);
    setActionError(null);
    setTriageError(null);
    if (changingInterest) {
      setPapers([]);
      setPapersLoadedFor(null);
      setIdeas([]);
      setIdeasLoadedFor(null);
      setPaperIdeas([]);
      setPaperIdeasLoadedFor(null);
      setRuns([]);
      setRunsLoadedFor(null);
    }
    setRunningId(id);
    try {
      const res = await fetch(`/api/interests/${id}/run`, { method: 'POST' });
      if (!res.ok) {
        setRunError(await responseError(res, 'Run failed'));
        setRunningId(null);
        await loadRuns(id);
        return;
      }

      const data: unknown = await res.json().catch(() => null);
      const parsed = runStartSchema.safeParse(data);
      if (!parsed.success) throw new Error('The server returned an unexpected run response.');
      const result = parsed.data;
      setActiveRunRequest({ interestId: id, runId: result.runId });
      setRunNotice(`Run #${result.runId} started. Watching progress…`);
      await Promise.all([
        loadPapers(id, emptyPaperFilters),
        loadRuns(id),
      ]);
    } catch (cause) {
      setActiveRunRequest(null);
      setRunningId(null);
      setRunError(errorMessage(cause, 'Network error while starting the search.'));
    }
  };

  const openPaper = (paper: Paper) => {
    setSelectedPaperId(paper.id);
    setPaperIdeas([]);
    setPaperIdeasLoadedFor(null);
    setPaperIdeasError(null);
    setActionError(null);
    setTriageError(null);
    void loadPaperIdeas(paper.id);
  };

  const closePaper = () => {
    const paperId = selectedPaperId;
    setSelectedPaperId(null);
    setPaperIdeas([]);
    setPaperIdeasLoadedFor(null);
    setPaperIdeasError(null);
    setActionError(null);
    if (paperId !== null) {
      window.requestAnimationFrame(() => document.getElementById(`paper-trigger-${paperId}`)?.focus());
    }
  };

  const toggleDismissed = async (paper: Paper) => {
    setSavingTriageId(`paper-${paper.id}`);
    setTriageError(null);
    try {
      const updated = await requestJson({
        url: `/api/papers/${paper.id}`,
        schema: paperSchema,
        init: {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dismissed: paper.dismissed !== 1 }),
        },
        fallback: 'Could not update the paper',
      });
      setPapers(current => current.map(item => item.id === updated.id ? updated : item));
      await loadPapers(paper.interest_id, paperFilters);
      window.requestAnimationFrame(() => {
        const trigger = document.getElementById(`paper-trigger-${paper.id}`) ?? document.getElementById('paper-keyword-filter');
        trigger?.focus();
      });
    } catch (cause) {
      setTriageError(errorMessage(cause, 'Could not update the paper.'));
    } finally {
      setSavingTriageId(null);
    }
  };

  const toggleStarred = async (idea: ResearchIdea, interestId: number) => {
    setSavingTriageId(`idea-${idea.id}`);
    setTriageError(null);
    try {
      const updated = await requestJson({
        url: `/api/ideas/${idea.id}`,
        schema: researchIdeaSchema,
        init: {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ starred: idea.starred !== 1 }),
        },
        fallback: 'Could not update the idea',
      });
      setIdeas(current => current.map(item => item.id === updated.id ? { ...item, ...updated } : item));
      setPaperIdeas(current => current.map(item => item.id === updated.id ? updated : item));
      if (selectedId === interestId) await loadIdeas(interestId, ideaFilters);
      if (selectedPaperId === idea.paper_id) await loadPaperIdeas(idea.paper_id);
    } catch (cause) {
      setTriageError(errorMessage(cause, 'Could not update the idea.'));
    } finally {
      setSavingTriageId(null);
    }
  };

  const saveNote = async (kind: 'paper' | 'idea', id: number, current: string | null): Promise<boolean> => {
    const target = `${kind}-${id}`;
    setSavingTriageId(target);
    setTriageError(null);
    try {
      if (kind === 'paper') {
        const updated = await requestJson({
          url: `/api/papers/${id}`,
          schema: paperSchema,
          init: {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ note: current ?? '' }),
          },
          fallback: 'Could not save the paper note',
        });
        setPapers(items => items.map(item => item.id === updated.id ? updated : item));
      } else {
        const updated = await requestJson({
          url: `/api/ideas/${id}`,
          schema: researchIdeaSchema,
          init: {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ note: current ?? '' }),
          },
          fallback: 'Could not save the idea note',
        });
        setIdeas(items => items.map(item => item.id === updated.id ? { ...item, ...updated } : item));
        setPaperIdeas(items => items.map(item => item.id === updated.id ? updated : item));
      }
      setNoteSavedId(target);
      window.setTimeout(() => setNoteSavedId(value => value === target ? null : value), 2000);
      return true;
    } catch (cause) {
      setTriageError(errorMessage(cause, 'Could not save the note.'));
      return false;
    } finally {
      setSavingTriageId(null);
    }
  };

  const handleRetryExtraction = async (paperId: number) => {
    setExtractingId(paperId);
    setActionError(null);
    try {
      const result = await requestJson({
        url: `/api/papers/${paperId}/extract`,
        schema: extractionResultSchema,
        init: { method: 'POST' },
        fallback: 'Could not extract the PDF',
      });
      if (!result.success) setActionError(result.error ?? 'Extraction failed.');
    } catch (cause) {
      setActionError(errorMessage(cause, 'Could not extract the PDF.'));
    } finally {
      setExtractingId(null);
      if (selectedId !== null) await loadPapers(selectedId, paperFilters);
      if (selectedPaperId === paperId) await loadPaperIdeas(paperId);
    }
  };

  const handleAnalyze = async (paperId: number) => {
    setAnalyzingId(paperId);
    setActionError(null);
    try {
      const result = await requestJson({
        url: `/api/papers/${paperId}/analyze`,
        schema: analysisResultSchema,
        init: { method: 'POST' },
        fallback: 'Could not analyze the paper',
      });
      if (!result.success) setActionError(result.error ?? 'Analysis failed.');
    } catch (cause) {
      setActionError(errorMessage(cause, 'Could not analyze the paper.'));
    } finally {
      setAnalyzingId(null);
      if (selectedId !== null) {
        await loadPapers(selectedId, paperFilters);
        await loadIdeas(selectedId, ideaFilters);
      }
      if (selectedPaperId === paperId) await loadPaperIdeas(paperId);
    }
  };

  const selectedInterest = interests.find(interest => interest.id === selectedId) ?? null;
  const selectedPaper = selectedPaperId === null ? null : papers.find(paper => paper.id === selectedPaperId) ?? null;
  const selectedPapers = selectedId === null ? [] : papers.filter(paper => paper.interest_id === selectedId);
  const selectedIdeas = selectedId === null ? [] : ideas.filter(idea => idea.interest_id === selectedId);
  const selectedRuns = selectedId === null ? [] : runs.filter(run => run.interest_id === selectedId);
  const activeRunDetails = activeRunRequest && selectedId === activeRunRequest.interestId
    ? selectedRuns.find(run => run.id === activeRunRequest.runId) ?? null
    : null;
  const papersLoaded = selectedId !== null && papersLoadedFor === selectedId;
  const ideasLoaded = selectedId !== null && ideasLoadedFor === selectedId;
  const paperIdeasLoaded = selectedPaperId !== null && paperIdeasLoadedFor === selectedPaperId;
  const runsLoaded = selectedId !== null && runsLoadedFor === selectedId;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#workspace-main">Skip to workspace</a>
      <header className="app-header">
        <p className="eyebrow">Research assistant</p>
        <h1>Research workspace</h1>
        <p>Move from a research interest to papers, follow-up ideas, and search runs.</p>
      </header>
      <div className="workspace-layout">
        <InterestManager
          interests={interests}
          selectedId={selectedId}
          loading={interestsLoading}
          loaded={interestsLoaded}
          error={interestsError}
          runningId={runningId}
          runDisabled={runningId !== null}
          onRetry={() => void loadInterests()}
          onSelect={handleSelect}
          onRun={id => void handleRun(id)}
          onDelete={handleDelete}
          onAdd={handleAdd}
          onUpdate={handleUpdateInterest}
          onSaveSchedule={handleSaveSchedule}
        />
        <main className="workspace-main" id="workspace-main">
          {selectedInterest ? (
            <>
              <div className="workspace-heading">
                <div>
                  <p className="eyebrow">Current interest</p>
                  <h2>{selectedInterest.name}</h2>
                  <p>{selectedInterest.query}</p>
                </div>
              </div>
              <WorkspaceTabs tab={tab} onChange={handleTab} />
              {runError ? <InlineError message={runError} /> : null}
              {runNotice ? <SuccessState>{runNotice}</SuccessState> : null}
              {activeRunRequest && selectedId === activeRunRequest.interestId ? (
                <div className="active-run" aria-live="polite">
                  {activeRunDetails
                    ? <RunCard run={activeRunDetails} />
                    : <LoadingState label={`run #${activeRunRequest.runId} progress`} />}
                  {runsError ? <InlineError message={runsError} /> : null}
                </div>
              ) : runningId === selectedId ? <LoadingState label="starting search run" /> : null}
              <div
                className="workspace-panel"
                role="tabpanel"
                id={`panel-${tab}`}
                aria-labelledby={`tab-${tab}`}
                tabIndex={0}
              >
                {tab === 'papers' ? (
                  selectedPaper ? (
                    <PaperDetail
                      paper={selectedPaper}
                      ideas={paperIdeas}
                      ideasLoading={paperIdeasLoading}
                      ideasLoaded={paperIdeasLoaded}
                      ideasError={paperIdeasError}
                      actionError={actionError}
                      triageError={triageError}
                      extracting={extractingId === selectedPaper.id}
                      analyzing={analyzingId === selectedPaper.id}
                      savingTriageId={savingTriageId}
                      noteSavedId={noteSavedId}
                      onBack={closePaper}
                      onRetryIdeas={() => void loadPaperIdeas(selectedPaper.id)}
                      onRetryExtraction={paperId => void handleRetryExtraction(paperId)}
                      onAnalyze={paperId => void handleAnalyze(paperId)}
                      onToggleStar={idea => {
                        if (selectedId !== null) void toggleStarred(idea, selectedId);
                      }}
                      onSavePaperNote={value => saveNote('paper', selectedPaper.id, value)}
                      onSaveIdeaNote={(value, id) => saveNote('idea', id, value)}
                    />
                  ) : selectedPaperId !== null ? (
                    <div className="unavailable-paper">
                      <EmptyState title="This paper is not available in the current results">
                        Return to the paper list and choose another paper.
                      </EmptyState>
                      <button type="button" className="button" onClick={closePaper}>Back to papers</button>
                    </div>
                  ) : (
                    <PaperList
                      papers={selectedPapers}
                      loading={papersLoading}
                      loaded={papersLoaded}
                      error={papersError}
                      filters={paperFilters}
                      triageError={triageError}
                      savingTriageId={savingTriageId}
                      noteSavedId={noteSavedId}
                      onRetry={() => {
                        if (selectedId !== null) void loadPapers(selectedId, paperFilters);
                      }}
                      onFiltersChange={updatePaperFilters}
                      onClearFilters={clearPaperFilters}
                      onOpenPaper={openPaper}
                      onToggleDismissed={paper => void toggleDismissed(paper)}
                      onSaveNote={(value, id) => saveNote('paper', id, value)}
                    />
                  )
                ) : null}
                {tab === 'ideas' ? (
                  <IdeaList
                    ideas={selectedIdeas}
                    loading={ideasLoading}
                    loaded={ideasLoaded}
                    error={ideasError}
                    filters={ideaFilters}
                    triageError={triageError}
                    savingTriageId={savingTriageId}
                    noteSavedId={noteSavedId}
                    onRetry={() => {
                      if (selectedId !== null) void loadIdeas(selectedId, ideaFilters);
                    }}
                    onFiltersChange={updateIdeaFilters}
                    onClearFilters={clearIdeaFilters}
                    onToggleStar={idea => { void toggleStarred(idea, idea.interest_id); }}
                    onSaveNote={(value, id) => saveNote('idea', id, value)}
                  />
                ) : null}
                {tab === 'runs' ? (
                  <RunList
                    runs={selectedRuns}
                    loading={runsLoading}
                    loaded={runsLoaded}
                    error={runsError}
                    onRetry={() => {
                      if (selectedId !== null) void loadRuns(selectedId);
                    }}
                  />
                ) : null}
              </div>
            </>
          ) : interestsLoading && !interestsLoaded ? (
            <LoadingState label="research workspace" />
          ) : (
            <EmptyState title="Choose a research interest">
              Select an interest on the left to open its research workspace.
            </EmptyState>
          )}
        </main>
      </div>
    </div>
  );
}
