import { Cron } from 'croner';

/**
 * Validate a 5-field cron expression. Returns a human-readable error
 * message, or null when the expression is valid.
 */
export function validateCronExpression(expr: unknown): string | null {
  if (typeof expr !== 'string' || expr.trim() === '') {
    return 'Cron expression is required';
  }
  const trimmed = expr.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return `Cron expression must have exactly 5 fields (minute hour day month weekday), got ${fields.length}`;
  }
  try {
    new Cron(trimmed);
    return null;
  } catch (err) {
    return `Invalid cron expression: ${err instanceof Error ? err.message : String(err)}`;
  }
}
