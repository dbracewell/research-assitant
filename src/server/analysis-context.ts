import type { ExtractedPage } from '../db/index.js';

export type AnalysisSectionKind =
  | 'introduction'
  | 'methods'
  | 'experiments'
  | 'limitations'
  | 'conclusion'
  | 'other';

type CategoryKind = Exclude<AnalysisSectionKind, 'other'>;

type CategoryDefinition = {
  kind: CategoryKind;
  label: string;
  heading: RegExp;
  keyword: RegExp;
};

const CATEGORY_DEFINITIONS: CategoryDefinition[] = [
  {
    kind: 'introduction',
    label: 'Introduction',
    heading: /^(?:abstract|introduction)\b/i,
    keyword: /\bintroduction\b/i,
  },
  {
    kind: 'methods',
    label: 'Methods',
    heading: /^(?:methods?|methodology|approach)\b/i,
    keyword: /\b(?:methods?|methodology|approach)\b/i,
  },
  {
    kind: 'experiments',
    label: 'Experiments',
    heading: /^(?:experiments?|experimental|evaluation|results?|datasets?)\b/i,
    keyword: /\b(?:experiments?|experimental|evaluation|results?|datasets?)\b/i,
  },
  {
    kind: 'limitations',
    label: 'Limitations',
    heading: /^(?:limitations?|future work|challenges?)\b/i,
    keyword: /\b(?:limitations?|future work|shortcomings?|weaknesses?)\b/i,
  },
  {
    kind: 'conclusion',
    label: 'Conclusion',
    heading: /^(?:conclusions?|concluding remarks)\b/i,
    keyword: /\b(?:conclusions?|concluding remarks)\b/i,
  },
];

type ContextCandidate = {
  page: number;
  section: string;
  kind: AnalysisSectionKind;
  text: string;
  matchIndex: number;
  isHeading: boolean;
};

type HeadingMatch = {
  index: number;
  line: string;
  definition: CategoryDefinition;
};

function formatPages(pages: ExtractedPage[]): string {
  return pages
    .map(page => `--- Page ${page.page} ---\n${page.text}`)
    .join('\n\n')
    .trim();
}

/** Recover page boundaries from the stable markers written by extraction. */
export function parsePageMarkers(text: string): ExtractedPage[] {
  const marker = /^--- Page (\d+) ---\n/gm;
  const matches = [...text.matchAll(marker)];
  if (matches.length === 0) return [];

  return matches.map((match, index) => {
    const contentStart = (match.index ?? 0) + match[0].length;
    const contentEnd = index + 1 < matches.length ? matches[index + 1].index ?? text.length : text.length;
    const pageText = text.slice(contentStart, contentEnd).trim();
    return { page: Number(match[1]), text: pageText };
  });
}

function headingDefinition(line: string): CategoryDefinition | null {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.length > 120) return null;
  // PDF extractors commonly retain section numbers on the heading line.
  const withoutNumber = trimmed.replace(/^\d+(?:\.\d+)*[.)]?\s+/, '');
  return CATEGORY_DEFINITIONS.find(definition => definition.heading.test(withoutNumber)) ?? null;
}

function headingsInPage(page: ExtractedPage): HeadingMatch[] {
  const headings: HeadingMatch[] = [];
  let offset = 0;
  for (const line of page.text.split('\n')) {
    const definition = headingDefinition(line);
    if (definition) headings.push({ index: offset, line: line.trim(), definition });
    offset += line.length + 1;
  }
  return headings;
}

function bodyMatches(page: ExtractedPage, definition: CategoryDefinition): number[] {
  const expression = new RegExp(definition.keyword.source, 'gi');
  return [...page.text.matchAll(expression)].map(match => match.index ?? 0);
}

function isLateSection(kind: AnalysisSectionKind): boolean {
  return kind === 'limitations' || kind === 'conclusion';
}

/**
 * Choose one useful location for each major paper section. Headings win over
 * incidental keyword matches; late sections prefer their last occurrence so
 * a front-only selection cannot hide a final limitations or conclusion page.
 */
function sectionCandidates(pages: ExtractedPage[]): ContextCandidate[] {
  const selected: ContextCandidate[] = [];

  for (const definition of CATEGORY_DEFINITIONS) {
    const options: ContextCandidate[] = [];
    for (const page of pages) {
      const headings = headingsInPage(page).filter(heading => heading.definition.kind === definition.kind);
      const matches = bodyMatches(page, definition);
      let matchIndex = -1;
      let section = definition.label;
      let isHeading = false;

      if (headings.length > 0) {
        const heading = isLateSection(definition.kind) ? headings[headings.length - 1] : headings[0];
        matchIndex = heading.index;
        section = heading.line;
        isHeading = true;
      } else if (matches.length > 0) {
        matchIndex = isLateSection(definition.kind) ? matches[matches.length - 1] : matches[0];
      } else {
        continue;
      }

      options.push({
        page: page.page,
        section,
        kind: definition.kind,
        text: page.text,
        matchIndex,
        isHeading,
      });
    }

    // A real heading is stronger evidence than an incidental keyword on a
    // later page (for example, a conclusion mentioning its limitations).
    const headingOptions = options.filter(option => option.isHeading);
    const sectionOptions = headingOptions.length > 0 ? headingOptions : options;
    const choice = isLateSection(definition.kind) ? sectionOptions[sectionOptions.length - 1] : sectionOptions[0];
    if (choice) selected.push(choice);
  }

  // Keep the opening and closing of papers whose headings use unfamiliar
  // terminology. If a page already contributed a section, do not spend budget
  // on a duplicate excerpt.
  const boundaryPages = [pages[0], pages[pages.length - 1]];
  for (const page of boundaryPages) {
    if (!page || selected.some(candidate => candidate.page === page.page)) continue;
    selected.push({
      page: page.page,
      section: 'Paper text',
      kind: 'other',
      text: page.text,
      matchIndex: page === pages[pages.length - 1] ? page.text.length : 0,
      isHeading: false,
    });
  }

  if (selected.length === 0) {
    const middle = pages[Math.floor(pages.length / 2)];
    for (const page of [pages[0], middle, pages[pages.length - 1]]) {
      if (!page || selected.some(candidate => candidate.page === page.page)) continue;
      selected.push({
        page: page.page,
        section: 'Paper text',
        kind: 'other',
        text: page.text,
        matchIndex: 0,
        isHeading: false,
      });
    }
  }

  return selected.sort((left, right) => left.page - right.page || left.matchIndex - right.matchIndex);
}

function excerptAround(candidate: ContextCandidate, maxChars: number): string {
  const text = candidate.text;
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return '…';

  // Limitations and conclusions often carry their most important caveat at
  // the end of a long page. Keep that tail rather than the page's first words.
  if (isLateSection(candidate.kind)) {
    return `…${text.slice(-(maxChars - 1))}`;
  }

  const contentBudget = Math.max(1, maxChars - 2);
  const anchor = candidate.matchIndex >= 0 ? candidate.matchIndex : 0;
  const latestStart = Math.max(0, text.length - contentBudget);
  const start = Math.max(0, Math.min(latestStart, anchor - Math.floor(contentBudget / 3)));
  let excerpt = text.slice(start, start + contentBudget);
  if (start > 0) excerpt = `…${excerpt}`;
  if (start + contentBudget < text.length) excerpt = `${excerpt}…`;
  return excerpt.slice(0, maxChars);
}

function renderCandidate(candidate: ContextCandidate, maxChars: number): string {
  const prefix = `--- Page ${candidate.page} ---\n${candidate.section}\n`;
  if (prefix.length >= maxChars) return prefix.slice(0, maxChars);
  return prefix + excerptAround(candidate, maxChars - prefix.length);
}

/**
 * Select page/section-aware excerpts within a character budget. With no
 * budget, or when the complete paper fits, the complete page text is returned.
 */
export function selectAnalysisContext(pages: ExtractedPage[], maxChars?: number): string {
  if (pages.length === 0) return '';
  const complete = formatPages(pages);
  if (maxChars === undefined || complete.length <= maxChars) return complete;
  if (!Number.isFinite(maxChars) || maxChars <= 0) {
    throw new Error('The analysis context budget must be a positive number');
  }

  const candidates = sectionCandidates(pages);
  if (candidates.length === 0) return complete.slice(0, maxChars);
  const separator = '\n\n';
  const separatorChars = separator.length * (candidates.length - 1);
  const available = Math.max(candidates.length, maxChars - separatorChars);
  const base = Math.floor(available / candidates.length);
  let remainder = available - base * candidates.length;
  const budgets = candidates.map(() => {
    const extra = remainder > 0 ? 1 : 0;
    remainder -= extra;
    return base + extra;
  });
  const rendered = candidates.map((candidate, index) => renderCandidate(candidate, budgets[index]));
  const context = rendered.join(separator);
  // The fallback is only reachable for budgets too small to hold even the
  // separators and labels. Normal paper budgets never take this path.
  return context.length <= maxChars ? context : context.slice(0, maxChars);
}
