import { z } from 'zod';

// Personal notes are intentionally short: one or two sentences of triage
// context. Bounded so a runaway paste cannot bloat the DB or the feed UI.
export const NOTE_MAX_LENGTH = 500;

const triageFlags = {
  dismissed: z.boolean().optional(),
  starred: z.boolean().optional(),
  note: z.string().trim().max(NOTE_MAX_LENGTH, `Note must be at most ${NOTE_MAX_LENGTH} characters`).optional(),
};

export const IdeaTriageSchema = z.object(triageFlags).strict();
export const PaperTriageSchema = z.object(triageFlags).strict();

export type IdeaTriagePayload = z.infer<typeof IdeaTriageSchema>;
export type PaperTriagePayload = z.infer<typeof PaperTriageSchema>;
