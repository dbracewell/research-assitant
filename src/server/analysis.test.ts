import { describe, it, expect } from 'vitest';
import {
  parseLlmAnalysis,
  stripCodeFences,
  buildAnalysisPrompt,
  LLM_PROMPT_MAX_CHARS,
} from './analysis.js';

describe('stripCodeFences', () => {
  it('removes json markdown fences', () => {
    const raw = '```json\n{"summary": "s", "ideas": []}\n```';
    expect(stripCodeFences(raw)).toBe('{"summary": "s", "ideas": []}');
  });

  it('removes bare markdown fences', () => {
    const raw = '```\n{"summary": "s"}\n```';
    expect(stripCodeFences(raw)).toBe('{"summary": "s"}');
  });

  it('leaves plain JSON untouched', () => {
    const raw = '{"summary": "s"}';
    expect(stripCodeFences(raw)).toBe(raw);
  });
});

describe('parseLlmAnalysis', () => {
  const valid = JSON.stringify({
    summary: 'The paper proposes a new method for X and shows 20% gains over baselines.',
    ideas: [
      {
        title: 'Scale the method to long contexts',
        gap_description: 'All experiments use inputs shorter than 2k tokens.',
        proposed_followup: 'Benchmark the method on 32k-token tasks and study degradation.',
      },
      {
        title: 'Analyze failure modes',
        gap_description: 'The paper reports no error analysis on adversarial inputs.',
        proposed_followup: 'Build a red-team suite and quantify robustness across languages.',
      },
    ],
  });

  it('accepts valid summary plus non-empty ideas list', () => {
    const parsed = parseLlmAnalysis(valid);
    expect(parsed.summary).toContain('new method');
    expect(parsed.ideas).toHaveLength(2);
    expect(parsed.ideas[0].title).toBeTruthy();
    expect(parsed.ideas[0].gap_description).toBeTruthy();
    expect(parsed.ideas[0].proposed_followup).toBeTruthy();
  });

  it('accepts JSON wrapped in markdown fences', () => {
    const parsed = parseLlmAnalysis(`\`\`\`json\n${valid}\n\`\`\``);
    expect(parsed.ideas).toHaveLength(2);
  });

  it('rejects malformed JSON', () => {
    expect(() => parseLlmAnalysis('this is not json')).toThrow(/not valid JSON/);
  });

  it('rejects missing summary', () => {
    const raw = JSON.stringify({ ideas: [{ title: 't', gap_description: 'g', proposed_followup: 'f' }] });
    expect(() => parseLlmAnalysis(raw)).toThrow(/summary/);
  });

  it('rejects empty ideas list', () => {
    const raw = JSON.stringify({ summary: 's', ideas: [] });
    expect(() => parseLlmAnalysis(raw)).toThrow(/at least one follow-up idea/);
  });

  it('rejects ideas missing required fields', () => {
    const raw = JSON.stringify({ summary: 's', ideas: [{ title: 't', gap_description: 'g' }] });
    expect(() => parseLlmAnalysis(raw)).toThrow(/proposed_followup/);
  });

  it('rejects blank-string required fields', () => {
    const raw = JSON.stringify({ summary: '  ', ideas: [{ title: 't', gap_description: 'g', proposed_followup: 'f' }] });
    expect(() => parseLlmAnalysis(raw)).toThrow(/summary/);
  });
});

describe('buildAnalysisPrompt', () => {
  it('includes title, abstract and full text in the prompt', () => {
    const prompt = buildAnalysisPrompt({
      title: 'A Study of X',
      abstract: 'We study X.',
      extractedText: 'The full paper text begins here.',
    });
    expect(prompt).toContain('A Study of X');
    expect(prompt).toContain('We study X.');
    expect(prompt).toContain('The full paper text begins here.');
    expect(prompt).toContain('"ideas"');
    expect(prompt).toContain('gap_description');
    expect(prompt).toContain('proposed_followup');
  });

  it('omits the abstract section when the paper has none', () => {
    const prompt = buildAnalysisPrompt({
      title: 'A Study of X',
      abstract: null,
      extractedText: 'text',
    });
    expect(prompt).not.toContain('Abstract (from the repository)');
  });

  it('respects the configured prompt character budget', () => {
    const text = 'word '.repeat(100000); // 500k chars
    const budget = 5000;
    const prompt = buildAnalysisPrompt(
      { title: 'T', abstract: null, extractedText: text },
      { maxTextChars: budget },
    );
    // The prompt must contain the requested instructions; the full text is
    // truncated to the budget, so total length stays bounded.
    expect(prompt.length).toBeLessThan(budget + 1200);
    expect(prompt.endsWith('…')).toBe(true);
  });

  it('retains text beyond the legacy prompt budget by default', () => {
    const text = `${'x'.repeat(LLM_PROMPT_MAX_CHARS + 5000)} LIMITATIONS-AT-END`;
    const prompt = buildAnalysisPrompt({ title: 'T', abstract: null, extractedText: text });
    expect(prompt).toContain(text);
    expect(prompt).toContain('LIMITATIONS-AT-END');
    expect(prompt.endsWith('…')).toBe(false);
  });

  it('does not truncate text within the budget', () => {
    const prompt = buildAnalysisPrompt(
      { title: 'T', abstract: null, extractedText: 'short text' },
      { maxTextChars: 100 },
    );
    expect(prompt).toContain('short text');
    expect(prompt).not.toContain('…');
  });
});
