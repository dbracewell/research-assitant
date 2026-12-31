import { describe, it, expect } from 'vitest';
import { IdeaTriageSchema, PaperTriageSchema, NOTE_MAX_LENGTH } from './validation.js';

describe('Triage payload validation', () => {
  it('accepts a starred boolean flag', () => {
    const result = IdeaTriageSchema.safeParse({ starred: true });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.starred).toBe(true);
  });

  it('accepts a dismissed boolean flag', () => {
    const result = PaperTriageSchema.safeParse({ dismissed: false });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.dismissed).toBe(false);
  });

  it('accepts an empty note, clearing the saved note', () => {
    const result = PaperTriageSchema.safeParse({ note: '' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.note).toBe('');
  });

  it('accepts a note at the length boundary', () => {
    const result = IdeaTriageSchema.safeParse({ note: 'a'.repeat(NOTE_MAX_LENGTH) });
    expect(result.success).toBe(true);
  });

  it('rejects a note that exceeds the length limit', () => {
    const result = PaperTriageSchema.safeParse({ note: 'a'.repeat(NOTE_MAX_LENGTH + 1) });
    expect(result.success).toBe(false);
  });

  it('rejects non-boolean flags', () => {
    const result = IdeaTriageSchema.safeParse({ starred: 'yes' });
    expect(result.success).toBe(false);
    const result2 = PaperTriageSchema.safeParse({ dismissed: 1 });
    expect(result2.success).toBe(false);
  });

  it('rejects non-string notes', () => {
    const result = IdeaTriageSchema.safeParse({ note: 42 });
    expect(result.success).toBe(false);
  });

  it('rejects unknown fields', () => {
    const result = PaperTriageSchema.safeParse({ dismissed: true, title: 'hacked' });
    expect(result.success).toBe(false);
  });

  it('accepts an empty object (PATCH with no changes)', () => {
    const result = IdeaTriageSchema.partial().safeParse({});
    expect(result.success).toBe(true);
  });
});
