import { describe, it, expect } from 'vitest';
import { z } from 'zod';

const InterestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  query: z.string().trim().min(1, 'Query is required'),
});

describe('Interest validation', () => {
  it('rejects empty name', () => {
    const result = InterestSchema.safeParse({ name: '   ', query: 'q' });
    expect(result.success).toBe(false);
  });

  it('rejects empty query', () => {
    const result = InterestSchema.safeParse({ name: 'n', query: '' });
    expect(result.success).toBe(false);
  });

  it('trims valid input', () => {
    const result = InterestSchema.safeParse({ name: '  a ', query: '  b  ' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe('a');
      expect(result.data.query).toBe('b');
    }
  });
});
