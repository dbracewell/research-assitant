import { describe, expect, it } from 'vitest';
import {
  scheduleDraftError,
  scheduleDraftFor,
  withScheduleDraft,
  withoutScheduleDraft,
  type ScheduleDrafts,
} from '../client/src/schedule-drafts';

const interests = [
  { id: 1, cron_expression: '0 9 * * *' },
  { id: 2, cron_expression: '30 14 * * 1' },
];

describe('schedule drafts', () => {
  it('requires an expression when enabling a schedule', () => {
    expect(scheduleDraftError({ enabled: true, expression: '   ' })).toBe(
      'A cron expression is required when the schedule is enabled',
    );
  });

  it('rejects invalid cron input', () => {
    expect(scheduleDraftError({ enabled: false, expression: 'not a cron' })).toContain(
      'Cron expression',
    );
  });

  it('keeps drafts isolated by interest ID', () => {
    const initial: ScheduleDrafts = {};
    const first = withScheduleDraft({ drafts: initial, id: 1, expression: '*/10 8 * * *' });
    const second = withScheduleDraft({ drafts: first, id: 2, expression: '*/20 16 * * *' });

    expect(scheduleDraftFor({ drafts: second, interest: interests[0] })).toBe('*/10 8 * * *');
    expect(scheduleDraftFor({ drafts: second, interest: interests[1] })).toBe('*/20 16 * * *');

    const afterFirstSaved = withoutScheduleDraft({ drafts: second, id: 1 });
    expect(scheduleDraftFor({ drafts: afterFirstSaved, interest: interests[0] })).toBe('0 9 * * *');
    expect(scheduleDraftFor({ drafts: afterFirstSaved, interest: interests[1] })).toBe('*/20 16 * * *');
  });
});
