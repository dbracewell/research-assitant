import { describe, it, expect } from 'vitest';
import {
  parseLlmAnalysis,
  stripCodeFences,
  buildAnalysisPrompt,
  selectAnalysisContext,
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
  const validAnalysis = {
    summary: 'The paper proposes a new method for X and shows 20% gains over baselines.',
    ideas: [
      {
        title: 'Scale the method to long contexts',
        gap_description: 'All experiments use inputs shorter than 2k tokens.',
        proposed_followup: 'Benchmark the method on 32k-token tasks and study degradation.',
        evidence: { page: 4, section: 'Limitations', quote: 'All experiments use inputs shorter than 2k tokens.' },
      },
      {
        title: 'Analyze failure modes',
        gap_description: 'The paper reports no error analysis on adversarial inputs.',
        proposed_followup: 'Build a red-team suite and quantify robustness across languages.',
        evidence: { page: 5, section: 'Conclusion', quote: 'The paper reports no error analysis on adversarial inputs.' },
      },
    ],
  };
  const valid = JSON.stringify(validAnalysis);

  it('accepts valid summary plus non-empty ideas list', () => {
    const parsed = parseLlmAnalysis(valid);
    expect(parsed.summary).toContain('new method');
    expect(parsed.ideas).toHaveLength(2);
    expect(parsed.ideas[0].title).toBeTruthy();
    expect(parsed.ideas[0].gap_description).toBeTruthy();
    expect(parsed.ideas[0].proposed_followup).toBeTruthy();
    expect(parsed.ideas[0].evidence).toEqual(validAnalysis.ideas[0].evidence);
  });

  it('accepts JSON wrapped in markdown fences', () => {
    const parsed = parseLlmAnalysis(`\`\`\`json\n${valid}\n\`\`\``);
    expect(parsed.ideas).toHaveLength(2);
  });

  it('rejects malformed JSON', () => {
    expect(() => parseLlmAnalysis('this is not json')).toThrow(/not valid JSON/);
  });

  it('rejects missing summary', () => {
    const raw = JSON.stringify({ ideas: validAnalysis.ideas });
    expect(() => parseLlmAnalysis(raw)).toThrow(/summary/);
  });

  it('rejects an ideas list outside the 2 to 5 range', () => {
    const raw = JSON.stringify({ summary: 's', ideas: [] });
    expect(() => parseLlmAnalysis(raw)).toThrow(/2 to 5/);
    const tooMany = JSON.stringify({
      summary: 's',
      ideas: Array.from({ length: 6 }, (_, index) => validAnalysis.ideas[index % 2]),
    });
    expect(() => parseLlmAnalysis(tooMany)).toThrow(/2 to 5/);
  });

  it('rejects ideas missing required fields', () => {
    const ideas = validAnalysis.ideas.map((idea, index) => index === 0
      ? { ...idea, proposed_followup: undefined }
      : idea);
    const raw = JSON.stringify({ summary: 's', ideas });
    expect(() => parseLlmAnalysis(raw)).toThrow(/proposed_followup/);
  });

  it('rejects ideas missing evidence', () => {
    const ideas = validAnalysis.ideas.map((idea, index) => index === 0
      ? { title: idea.title, gap_description: idea.gap_description, proposed_followup: idea.proposed_followup }
      : idea);
    const raw = JSON.stringify({ summary: 's', ideas });
    expect(() => parseLlmAnalysis(raw)).toThrow(/evidence/);
  });

  it('rejects blank-string required fields', () => {
    const raw = JSON.stringify({ ...validAnalysis, summary: '  ' });
    expect(() => parseLlmAnalysis(raw)).toThrow(/summary/);
  });

  it('accepts exact quotes from the claimed stored page', () => {
    const pages = [
      { page: 1, text: '1. Introduction\nAn opening claim.' },
      { page: 7, text: '4. Limitations\nWe did not evaluate long contexts. The evaluation used only short inputs.' },
    ];
    const analysis = {
      ...validAnalysis,
      ideas: validAnalysis.ideas.map((idea, index) => ({
        ...idea,
        evidence: {
          page: 7,
          section: 'Limitations',
          quote: index === 0 ? 'We did not evaluate long contexts.' : 'The evaluation used only short inputs.',
        },
      })),
    };
    expect(() => parseLlmAnalysis(JSON.stringify(analysis), pages)).not.toThrow();
  });

  it('rejects unsupported quotes and quotes attributed to the wrong page', () => {
    const pages = [
      { page: 1, text: '1. Introduction\nAn opening claim.' },
      { page: 7, text: '4. Limitations\nWe did not evaluate long contexts.' },
    ];
    const unsupported = {
      ...validAnalysis,
      ideas: validAnalysis.ideas.map((idea, index) => ({
        ...idea,
        evidence: {
          page: 7,
          section: 'Limitations',
          quote: index === 0 ? 'This claim is not in the PDF.' : 'We did not evaluate long contexts.',
        },
      })),
    };
    expect(() => parseLlmAnalysis(JSON.stringify(unsupported), pages)).toThrow(/exact quote from page 7/);

    const wrongPage = {
      ...validAnalysis,
      ideas: validAnalysis.ideas.map((idea, index) => ({
        ...idea,
        evidence: {
          page: index === 0 ? 1 : 7,
          section: 'Limitations',
          quote: 'We did not evaluate long contexts.',
        },
      })),
    };
    expect(() => parseLlmAnalysis(JSON.stringify(wrongPage), pages)).toThrow(/exact quote from page 1/);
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
    expect(prompt).toContain('evidence');
  });

  it('omits the abstract section when the paper has none', () => {
    const prompt = buildAnalysisPrompt({
      title: 'T',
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

  it('reports an invalid prompt budget instead of silently ignoring it', () => {
    expect(() => buildAnalysisPrompt(
      { title: 'T', abstract: null, extractedText: 'text' },
      { maxTextChars: 0 },
    )).toThrow(/positive number/);
  });

  it('uses a prompt budget configured after module load', () => {
    const previousBudget = process.env.LLM_PROMPT_MAX_CHARS;
    process.env.LLM_PROMPT_MAX_CHARS = '100';
    const extractedText = 'x'.repeat(500);
    try {
      const prompt = buildAnalysisPrompt({ title: 'T', abstract: null, extractedText });
      expect(prompt).not.toContain(extractedText);
      expect(prompt).toContain('…');
    } finally {
      if (previousBudget === undefined) delete process.env.LLM_PROMPT_MAX_CHARS;
      else process.env.LLM_PROMPT_MAX_CHARS = previousBudget;
    }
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

  it('selects late experiments, limitations, and conclusion within a small budget', () => {
    const pages = [
      { page: 1, text: `1. Introduction\nINTRODUCTION_MARKER\n${'intro '.repeat(100)}` },
      { page: 2, text: `2. Methods\nMETHODS_MARKER\n${'method '.repeat(100)}` },
      { page: 3, text: `3. Experiments\nEXPERIMENTS_MARKER\n${'experiment '.repeat(100)}` },
      { page: 4, text: `4. Limitations\n${'limitation '.repeat(100)}LIMITATIONS_MARKER` },
      { page: 5, text: `5. Conclusion\n${'conclusion '.repeat(100)}CONCLUSION_MARKER` },
    ];
    const context = selectAnalysisContext(pages, 800);
    expect(context.length).toBeLessThanOrEqual(800);
    expect(context).toContain('INTRODUCTION_MARKER');
    expect(context).toContain('METHODS_MARKER');
    expect(context).toContain('EXPERIMENTS_MARKER');
    expect(context).toContain('LIMITATIONS_MARKER');
    expect(context).toContain('CONCLUSION_MARKER');
    expect(context).toContain('--- Page 4 ---');
    expect(context).toContain('--- Page 5 ---');
  });

  it('prefers a real limitations heading over a later incidental keyword', () => {
    const pages = [
      { page: 4, text: `4. Limitations\n${'caveat '.repeat(80)}ACTUAL_LIMITATION` },
      { page: 5, text: `5. Conclusion\n${'closing '.repeat(80)}limitations mentioned incidentally` },
    ];
    const context = selectAnalysisContext(pages, 240);
    expect(context).toContain('--- Page 4 ---');
    expect(context).toContain('ACTUAL_LIMITATION');
    expect(context).toContain('--- Page 5 ---');
  });
});
