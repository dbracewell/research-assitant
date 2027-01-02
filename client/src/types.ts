import { z } from 'zod';

export const interestSchema = z.object({
  id: z.number(),
  name: z.string(),
  query: z.string(),
  created_at: z.string(),
  sources_enabled: z.string().optional(),
  cron_expression: z.string().nullable(),
  schedule_enabled: z.boolean(),
  next_run_at: z.string().nullable(),
});

export const extractionPreviewPageSchema = z.object({
  page: z.number(),
  text: z.string(),
  truncated: z.boolean(),
});

export const extractionPreviewSchema = z.object({
  pages: z.array(extractionPreviewPageSchema),
  truncated: z.boolean(),
});

export const paperSchema = z.object({
  id: z.number(),
  interest_id: z.number(),
  source: z.string(),
  external_id: z.string(),
  doi: z.string().nullable(),
  title: z.string(),
  authors: z.array(z.string()),
  abstract: z.string().nullable(),
  published_at: z.string().nullable(),
  pdf_url: z.string().nullable(),
  landing_url: z.string().nullable(),
  created_at: z.string(),
  extraction_status: z.string().nullable(),
  page_count: z.number().nullable(),
  word_count: z.number().nullable(),
  extraction_preview: extractionPreviewSchema.nullable(),
  extraction_error: z.string().nullable(),
  analysis_status: z.string().nullable(),
  summary: z.string().nullable(),
  analysis_error: z.string().nullable(),
  dismissed: z.number().nullable().transform(value => value ?? 0),
  note: z.string().nullable(),
});

export const researchIdeaSchema = z.object({
  id: z.number(),
  paper_id: z.number(),
  title: z.string(),
  gap_description: z.string(),
  proposed_followup: z.string(),
  evidence_page: z.number().int().positive().nullable(),
  evidence_section: z.string().nullable(),
  evidence_quote: z.string().nullable(),
  created_at: z.string(),
  starred: z.number().nullable().transform(value => value ?? 0),
  note: z.string().nullable(),
});

export const ideaWithPaperSchema = researchIdeaSchema.extend({
  paper_title: z.string(),
  pdf_url: z.string().nullable(),
  interest_id: z.number(),
  paper_dismissed: z.number(),
});

export const runWarningSchema = z.object({
  source: z.string(),
  error: z.string(),
});

export const runSchema = z.object({
  id: z.number(),
  interest_id: z.number(),
  trigger: z.enum(['scheduled', 'manual']),
  status: z.enum(['running', 'completed', 'failed']),
  papers_found: z.number(),
  pdfs_extracted: z.number(),
  papers_analyzed: z.number(),
  error_summary: z.string().nullable(),
  warnings: z.array(runWarningSchema).optional().transform(value => value ?? []),
  started_at: z.string(),
  finished_at: z.string().nullable(),
});

export const extractionResultSchema = z.object({
  success: z.boolean(),
  paperId: z.number(),
  pageCount: z.number().nullable(),
  wordCount: z.number().nullable(),
  error: z.string().nullable(),
});

export const analysisResultSchema = z.object({
  success: z.boolean(),
  paperId: z.number(),
  ideaCount: z.number().nullable(),
  error: z.string().nullable(),
});

export const runStartSchema = z.object({
  success: z.literal(true),
  runId: z.number(),
  interestId: z.number(),
  status: z.literal('running'),
});

export const interestListSchema = z.array(interestSchema);
export const paperListSchema = z.array(paperSchema);
export const ideaListSchema = z.array(ideaWithPaperSchema);
export const paperIdeaListSchema = z.array(researchIdeaSchema);
export const runListSchema = z.array(runSchema);

export type Interest = z.infer<typeof interestSchema>;
export type Paper = z.infer<typeof paperSchema>;
export type ResearchIdea = z.infer<typeof researchIdeaSchema>;
export type IdeaWithPaper = z.infer<typeof ideaWithPaperSchema>;
export type Run = z.infer<typeof runSchema>;

export type SourceSelection = {
  arxiv: boolean;
  openalex: boolean;
  acl_anthology: boolean;
};

export type PaperSourceFilter = 'all' | 'arxiv' | 'openalex' | 'acl_anthology';
export type PaperStatusFilter = 'all' | 'pending' | 'extracted' | 'analyzed' | 'failed';

export type PaperFilters = {
  keyword: string;
  source: PaperSourceFilter;
  status: PaperStatusFilter;
  includeDismissed: boolean;
};

export type IdeaFilters = {
  keyword: string;
  starredOnly: boolean;
};

export type WorkspaceTab = 'papers' | 'ideas' | 'runs';

export const emptyPaperFilters: PaperFilters = {
  keyword: '',
  source: 'all',
  status: 'all',
  includeDismissed: false,
};

export const emptyIdeaFilters: IdeaFilters = {
  keyword: '',
  starredOnly: false,
};

export function paperSourceFilter(value: string): PaperSourceFilter {
  if (value === 'arxiv' || value === 'openalex' || value === 'acl_anthology') return value;
  return 'all';
}

export function processingStatusFilter(value: string): PaperStatusFilter {
  if (value === 'pending' || value === 'extracted' || value === 'analyzed' || value === 'failed') return value;
  return 'all';
}
