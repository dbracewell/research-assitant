import { validateCronExpression } from '../../src/cron-validation';
import type { Interest } from './types';

/** Unsaved cron expressions, keyed by interest ID. */
export type ScheduleDrafts = Readonly<Record<number, string>>;

type InterestSchedule = Pick<Interest, 'id' | 'cron_expression'>;

export function scheduleDraftFor({
  drafts,
  interest,
}: {
  drafts: ScheduleDrafts;
  interest: InterestSchedule;
}): string {
  return drafts[interest.id] ?? interest.cron_expression ?? '';
}

export function withScheduleDraft({
  drafts,
  id,
  expression,
}: {
  drafts: ScheduleDrafts;
  id: number;
  expression: string;
}): ScheduleDrafts {
  return { ...drafts, [id]: expression };
}

export function withoutScheduleDraft({
  drafts,
  id,
}: {
  drafts: ScheduleDrafts;
  id: number;
}): ScheduleDrafts {
  const next: Record<number, string> = { ...drafts };
  delete next[id];
  return next;
}

/** Validate a draft without changing the saved schedule. */
export function scheduleDraftError({
  enabled,
  expression,
}: {
  enabled: boolean;
  expression: string;
}): string | null {
  const trimmed = expression.trim();
  if (!trimmed) {
    return enabled ? 'A cron expression is required when the schedule is enabled' : null;
  }
  return validateCronExpression(trimmed);
}
