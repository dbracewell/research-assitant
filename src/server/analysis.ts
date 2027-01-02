import { z } from 'zod';
import Database from 'better-sqlite3';
import {
  getDb,
  getPaperById,
  setAnalysisState,
  replacePaperIdeas,
  type ExtractedPage,
  type Paper,
} from '../db/index.js';
import { fetchErrorMessage } from './extraction.js';
import { parsePageMarkers, selectAnalysisContext } from './analysis-context.js';
import { findPageQuote } from './evidence-quote.js';

export { parsePageMarkers, selectAnalysisContext } from './analysis-context.js';

export const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 120000);
// Retained for compatibility. Full text is used unless a caller explicitly
// supplies maxTextChars or sets LLM_PROMPT_MAX_CHARS as an opt-in budget.
export const LLM_PROMPT_MAX_CHARS = Number(process.env.LLM_PROMPT_MAX_CHARS ?? 120000);

export const LLM_CONFIG = {
  get apiKey() {
    return process.env.LLM_API_KEY ?? '';
  },
  get baseUrl() {
    return process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1';
  },
  get model() {
    return process.env.LLM_MODEL ?? 'gpt-4o-mini';
  },
};

export const ResearchEvidenceSchema = z.object({
  page: z.number().int().positive('evidence page must be a positive integer'),
  section: z.string().trim().min(1, 'evidence section is required'),
  quote: z.string().trim().min(1, 'evidence quote is required'),
});

export const ResearchIdeaSchema = z.object({
  title: z.string().trim().min(1, 'title is required'),
  gap_description: z.string().trim().min(1, 'gap_description is required'),
  proposed_followup: z.string().trim().min(1, 'proposed_followup is required'),
  evidence: ResearchEvidenceSchema,
});

export const LlmAnalysisSchema = z.object({
  summary: z.string().trim().min(1, 'summary is required'),
  ideas: z.array(ResearchIdeaSchema)
    .min(2, 'Return 2 to 5 follow-up ideas')
    .max(5, 'Return 2 to 5 follow-up ideas'),
});

export type LlmAnalysis = z.infer<typeof LlmAnalysisSchema>;
export type ResearchIdeaFields = z.infer<typeof ResearchIdeaSchema>;

/**
 * Strip markdown code fences (```json ... ``` or ``` ... ```) if the model
 * wrapped its JSON output in them before parsing.
 */
export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fence = trimmed.match(/^```[a-zA-Z0-9_-]*\s*([\s\S]*?)\s*```$/);
  if (fence) {
    return fence[1].trim();
  }
  return trimmed;
}

export function parseLlmAnalysis(raw: string, pages?: ExtractedPage[]): LlmAnalysis {
  const json = stripCodeFences(raw);
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('LLM response is not valid JSON');
  }
  const parsed = LlmAnalysisSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    throw new Error(`Invalid LLM response: ${path}${issue?.message ?? 'failed validation'}`);
  }
  return pages ? groundAnalysisEvidence(parsed.data, pages) : parsed.data;
}

/**
 * Check every quote against the complete stored text of its claimed page, and
 * replace it with the page's own wording so stored evidence stays verbatim.
 */
export function groundAnalysisEvidence(analysis: LlmAnalysis, pages: ExtractedPage[]): LlmAnalysis {
  const ideas = analysis.ideas.map((idea, index) => {
    const page = pages.find(candidate => candidate.page === idea.evidence.page);
    if (!page) {
      throw new Error(`Invalid LLM response: idea ${index + 1} cites page ${idea.evidence.page}, which is not in the extracted PDF`);
    }
    const quote = findPageQuote(page.text, idea.evidence.quote);
    if (quote === null) {
      throw new Error(`Invalid LLM response: idea ${index + 1} evidence quote is not an exact quote from page ${idea.evidence.page}`);
    }
    return { ...idea, evidence: { ...idea.evidence, quote } };
  });
  return { ...analysis, ideas };
}

export type AnalysisInput = {
  title: string;
  abstract: string | null;
  extractedText: string;
  pages?: ExtractedPage[];
};

export type BuildPromptOptions = {
  maxTextChars?: number;
};

/**
 * Build the chat-completions message content for a paper analysis.
 * Full extracted text is included by default. An explicit maxTextChars budget
 * is available for callers that need to bound a prompt, but the old front-only
 * default would silently discard experiments, limitations, and conclusions.
 */
export function buildAnalysisPrompt(
  input: AnalysisInput,
  options: BuildPromptOptions = {},
): string {
  const configuredMaxTextChars = process.env.LLM_PROMPT_MAX_CHARS === undefined
    ? undefined
    : Number(process.env.LLM_PROMPT_MAX_CHARS);
  const maxTextChars = options.maxTextChars ?? configuredMaxTextChars;
  if (maxTextChars !== undefined && (!Number.isFinite(maxTextChars) || maxTextChars <= 0)) {
    throw new Error('LLM_PROMPT_MAX_CHARS must be a positive number');
  }

  const pages = input.pages && input.pages.length > 0
    ? input.pages
    : parsePageMarkers(input.extractedText);
  let text: string;
  if (pages.length > 0) {
    text = selectAnalysisContext(pages, maxTextChars);
  } else {
    // Retain the legacy behavior for callers that only have an unmarked text
    // string. The application itself always supplies page-aware extraction.
    text = input.extractedText;
    if (maxTextChars !== undefined && text.length > maxTextChars) {
      const cut = text.slice(0, maxTextChars);
      const lastSpace = cut.lastIndexOf(' ');
      text = (lastSpace > 0 ? cut.slice(0, lastSpace) : cut) + '…';
    }
  }
  const abstract = input.abstract ? `\n\nAbstract (from the repository):\n${input.abstract}` : '';
  return [
    'You are an academic research assistant helping a single researcher triage a new paper.',
    'Read the page/section-aware text of the paper below, identify the concrete research gaps, limitations, and open questions it leaves behind, and return ONLY a JSON object (no markdown, no commentary) with exactly this shape:',
    '{"summary": "a 3-5 sentence structured summary of the paper: what problem it tackles, the main method, key results, and its main limitations", "ideas": [{"title": "short title for a publishable follow-up idea", "gap_description": "the specific gap, limitation, or open question in this paper the idea addresses", "proposed_followup": "a concrete, publishable follow-up research angle that addresses the gap", "evidence": {"page": 1, "section": "the section containing the supporting text", "quote": "an exact quote copied from that PDF page"}}]}',
    'Return 2 to 5 ideas. Every idea must be grounded in the paper text, not generic advice. Each evidence.quote must be an exact substring of the extracted text on evidence.page, and evidence.section must name the section containing that quote.',
    `Paper title: ${input.title}`,
    abstract,
    '',
    'Paper text (page/section labels preserved when excerpted):',
    text,
  ].join('\n');
}

async function callChatCompletions(prompt: string): Promise<string> {
  if (!LLM_CONFIG.apiKey) {
    throw new Error('LLM_API_KEY is not set');
  }
  const url = `${LLM_CONFIG.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${LLM_CONFIG.apiKey}`,
      },
      body: JSON.stringify({
        model: LLM_CONFIG.model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.2,
        response_format: { type: 'json_object' },
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const detail = body ? `: ${body.slice(0, 300)}` : '';
      throw new Error(`LLM request failed with HTTP ${res.status}${detail}`);
    }
    const data = (await res.json()) as unknown;
    const content = (data as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim() === '') {
      throw new Error('LLM response contained no message content');
    }
    return content;
  } finally {
    clearTimeout(timeout);
  }
}

export type AnalyzeResult =
  | { kind: 'analyzed'; ideaCount: number }
  | { kind: 'failed'; error: string };

const storedAnalysisPagesSchema = z.array(z.object({
  page: z.number().int().positive(),
  text: z.string(),
}));

function completeStoredPages(paper: Paper): ExtractedPage[] {
  const invalidExtraction = (): Error => new Error(
    'Full page-aware PDF extraction is required before analysis. Re-extract the PDF.',
  );
  if (!paper.extracted_pages_json || paper.page_count === null || paper.page_count === undefined) {
    throw invalidExtraction();
  }

  let value: unknown;
  try {
    value = JSON.parse(paper.extracted_pages_json);
  } catch {
    throw invalidExtraction();
  }
  const parsed = storedAnalysisPagesSchema.safeParse(value);
  if (
    !parsed.success
    || parsed.data.length === 0
    || parsed.data.length !== paper.page_count
    || !parsed.data.some(page => page.text.trim().length > 0)
  ) {
    throw invalidExtraction();
  }
  const pageNumbers = new Set(parsed.data.map(page => page.page));
  if (pageNumbers.size !== parsed.data.length) throw invalidExtraction();
  return parsed.data;
}

/**
 * Analyze a paper using the configured LLM endpoint. Requires the paper to
 * have extracted full text. Records analysis_status, summary and
 * analysis_error on the paper and reconciles its follow-up ideas in
 * research_ideas without discarding saved triage.
 */
export async function analyzePaperById(paperId: number, db?: Database.Database): Promise<AnalyzeResult> {
  const database = db ?? getDb();
  const paper = getPaperById(database, paperId);
  if (!paper) {
    return { kind: 'failed', error: 'Paper not found' };
  }
  if (paper.extraction_status !== 'extracted' || !paper.extracted_text?.trim()) {
    const message = paper.extraction_status === 'failed'
      ? 'PDF extraction must succeed before analysis. Run extraction again.'
      : 'Extracted full text is required before analysis. Run extraction first.';
    setAnalysisState(database, paperId, 'failed', null, message);
    return { kind: 'failed', error: message };
  }
  let pages: ExtractedPage[];
  try {
    pages = completeStoredPages(paper);
  } catch (err) {
    const message = fetchErrorMessage(err, 'Full page-aware PDF extraction is required before analysis.');
    setAnalysisState(database, paperId, 'failed', null, message);
    return { kind: 'failed', error: message };
  }

  setAnalysisState(database, paperId, 'pending');
  try {
    const prompt = buildAnalysisPrompt({
      title: paper.title,
      abstract: paper.abstract,
      extractedText: paper.extracted_text,
      pages,
    });
    const raw = await callChatCompletions(prompt);
    const analysis = parseLlmAnalysis(raw, pages);
    const tx = database.transaction((a: LlmAnalysis) => {
      setAnalysisState(database, paperId, 'analyzed', a.summary, null);
      replacePaperIdeas(database, paperId, a.ideas.map(idea => ({
        title: idea.title,
        gap_description: idea.gap_description,
        proposed_followup: idea.proposed_followup,
        evidence_page: idea.evidence.page,
        evidence_section: idea.evidence.section,
        evidence_quote: idea.evidence.quote,
      })));
    });
    tx(analysis);
    return { kind: 'analyzed', ideaCount: analysis.ideas.length };
  } catch (err) {
    const message = fetchErrorMessage(err, 'Unknown LLM error');
    setAnalysisState(database, paperId, 'failed', null, message);
    return { kind: 'failed', error: message };
  }
}
