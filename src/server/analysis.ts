import { z } from 'zod';
import Database from 'better-sqlite3';
import { getDb, getPaperById, setAnalysisState, replacePaperIdeas } from '../db/index.js';
import { fetchErrorMessage } from './extraction.js';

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

export const ResearchIdeaSchema = z.object({
  title: z.string().trim().min(1, 'title is required'),
  gap_description: z.string().trim().min(1, 'gap_description is required'),
  proposed_followup: z.string().trim().min(1, 'proposed_followup is required'),
});

export const LlmAnalysisSchema = z.object({
  summary: z.string().trim().min(1, 'summary is required'),
  ideas: z.array(ResearchIdeaSchema).min(1, 'at least one follow-up idea is required'),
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

export function parseLlmAnalysis(raw: string): LlmAnalysis {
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
  return parsed.data;
}

export type AnalysisInput = {
  title: string;
  abstract: string | null;
  extractedText: string;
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
  const maxTextChars = options.maxTextChars ?? (
    process.env.LLM_PROMPT_MAX_CHARS === undefined ? undefined : LLM_PROMPT_MAX_CHARS
  );
  let text = input.extractedText;
  if (maxTextChars !== undefined && Number.isFinite(maxTextChars) && text.length > maxTextChars) {
    const cut = text.slice(0, maxTextChars);
    const lastSpace = cut.lastIndexOf(' ');
    text = (lastSpace > 0 ? cut.slice(0, lastSpace) : cut) + '…';
  }
  const abstract = input.abstract ? `\n\nAbstract (from the repository):\n${input.abstract}` : '';
  return [
    'You are an academic research assistant helping a single researcher triage a new paper.',
    'Read the full text of the paper below, identify the concrete research gaps, limitations, and open questions it leaves behind, and return ONLY a JSON object (no markdown, no commentary) with exactly this shape:',
    '{"summary": "a 3-5 sentence structured summary of the paper: what problem it tackles, the main method, key results, and its main limitations", "ideas": [{"title": "short title for a publishable follow-up idea", "gap_description": "the specific gap, limitation, or open question in this paper the idea addresses", "proposed_followup": "a concrete, publishable follow-up research angle that addresses the gap"}]}',
    'Return 2 to 5 ideas. Every idea must be grounded in the paper text, not generic advice.',
    `Paper title: ${input.title}`,
    abstract,
    '',
    'Full paper text:',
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
  setAnalysisState(database, paperId, 'pending');
  try {
    const prompt = buildAnalysisPrompt({
      title: paper.title,
      abstract: paper.abstract,
      extractedText: paper.extracted_text,
    });
    const raw = await callChatCompletions(prompt);
    const analysis = parseLlmAnalysis(raw);
    const tx = database.transaction((a: LlmAnalysis) => {
      setAnalysisState(database, paperId, 'analyzed', a.summary, null);
      replacePaperIdeas(database, paperId, a.ideas);
    });
    tx(analysis);
    return { kind: 'analyzed', ideaCount: analysis.ideas.length };
  } catch (err) {
    const message = fetchErrorMessage(err, 'Unknown LLM error');
    setAnalysisState(database, paperId, 'failed', null, message);
    return { kind: 'failed', error: message };
  }
}
