import { describe, it, expect, vi } from 'vitest';
import { Cron } from 'croner';
import { validateCronExpression, getNextRunTime } from './pipeline.js';
import { InterestScheduler, runWithLock } from './scheduler.js';

describe('validateCronExpression', () => {
  it('accepts valid 5-field expressions', () => {
    expect(validateCronExpression('* * * * *')).toBeNull();
    expect(validateCronExpression('0 9 * * 1')).toBeNull();
    expect(validateCronExpression('*/15 8-18 * * mon-fri')).toBeNull();
    expect(validateCronExpression(' 5 4 1 2 * ')).toBeNull(); // surrounding whitespace is trimmed
    expect(validateCronExpression('30 0 1 1 *')).toBeNull();
  });

  it('rejects expressions that are not 5 fields', () => {
    expect(validateCronExpression('* * * *')).not.toBeNull();
    expect(validateCronExpression('* * * * * *')).not.toBeNull();
    expect(validateCronExpression('')).not.toBeNull();
    expect(validateCronExpression('   ')).not.toBeNull();
    expect(validateCronExpression(undefined)).not.toBeNull();
    expect(validateCronExpression(123)).not.toBeNull();
  });

  it('rejects malformed values inside fields', () => {
    expect(validateCronExpression('99 * * * *')).not.toBeNull();
    expect(validateCronExpression('* 25 * * *')).not.toBeNull();
    expect(validateCronExpression('* * 32 * *')).not.toBeNull();
    expect(validateCronExpression('* * * 13 *')).not.toBeNull();
    expect(validateCronExpression('* * * * 9')).not.toBeNull();
    expect(validateCronExpression('a b c d e')).not.toBeNull();
  });

  it('error messages name the problem', () => {
    expect(validateCronExpression('99 * * * *')).toContain('99');
    expect(validateCronExpression('* * * *')).toContain('5');
  });
});

describe('getNextRunTime', () => {
  it('computes the next run after the given time', () => {
    const from = new Date('2026-01-01T12:30:00Z');
    const next = getNextRunTime('0 9 * * *', from);
    expect(next).not.toBeNull();
    if (!next) throw new Error('expected non-null');
    // Next 09:00 after 12:30 UTC on Jan 1 is Jan 2 09:00 UTC
    expect(next.getUTCHours()).toBe(9);
    expect(next.getUTCMinutes()).toBe(0);
    expect(next.getUTCMonth()).toBe(0);
    expect(next.getUTCDate()).toBe(2);
  });

  it('computes per-minute next run', () => {
    const from = new Date('2026-01-01T12:30:00Z');
    const next = getNextRunTime('* * * * *', from);
    expect(next).not.toBeNull();
    if (next) expect(next.getTime()).toBe(new Date('2026-01-01T12:31:00Z').getTime());
  });

  it('computes next run for step expressions', () => {
    const from = new Date('2026-01-01T12:07:00Z');
    const next = getNextRunTime('*/15 * * * *', from);
    expect(next).not.toBeNull();
    if (next) expect(next.getTime()).toBe(new Date('2026-01-01T12:15:00Z').getTime());
  });

  it('matches a plain Cron instance for the same expression', () => {
    const from = new Date('2026-03-15T08:00:00Z');
    const ours = getNextRunTime('0 12 * * 1-5', from);
    const croner = new Cron('0 12 * * 1-5').nextRun(from);
    expect(ours).not.toBeNull();
    expect(ours?.getTime()).toBe(croner?.getTime());
  });

  it('returns null for invalid expressions', () => {
    expect(getNextRunTime('99 * * * *')).toBeNull();
    expect(getNextRunTime('nope')).toBeNull();
  });
});

describe('runWithLock per-interest run lock', () => {
  it('skips overlapping invocations for the same key', async () => {
    let releaseFirst!: () => void;
    const gate = new Promise<void>(resolve => { releaseFirst = resolve; });
    const calls: number[] = [];

    const work = () => async () => {
      calls.push(calls.length + 1);
      await gate; // first call stays running until released
      if (calls.length >= 2) {
        releaseFirst();
      }
    };

    // The first call holds the gate; a second concurrent call must be skipped.
    const p1 = runWithLock('interest-1', work());
    const p2 = runWithLock('interest-1', work()); // overlaps with p1
    releaseFirst(); // release the first call
    await Promise.all([p1, p2]);

    expect(calls).toEqual([1]); // the overlapping second invocation was skipped
  });

  it('releases the lock when a run throws', async () => {
    const calls: number[] = [];
    const work = () => async () => {
      calls.push(calls.length + 1);
      throw new Error('boom');
    };

    await expect(runWithLock('interest-1', work())).rejects.toThrow('boom');
    // After the failure the lock must be free again: a new invocation runs.
    await expect(runWithLock('interest-1', work())).rejects.toThrow('boom');
    expect(calls).toEqual([1, 2]);
  });

  it('allows concurrent runs for different keys', async () => {
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });

    const pA = runWithLock('a', async () => { calls.push('a'); await gate; });
    const pB = runWithLock('b', async () => { calls.push('b'); });
    release();
    await Promise.all([pA, pB]);
    expect(calls.sort()).toEqual(['a', 'b']);
  });
});

describe('InterestScheduler', () => {
  it('syncJob registers a job only for enabled interests and removes it when disabled', () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const scheduler = new InterestScheduler({ run });

    scheduler.syncJob({ id: 1, cron_expression: '* * * * *', schedule_enabled: 1 });
    expect(scheduler['jobs'].has(1)).toBe(true);
    // The job is registered with a valid next run time.
    expect(scheduler['jobs'].get(1)!.nextRun()).not.toBeNull();

    scheduler.syncJob({ id: 1, cron_expression: '* * * * *', schedule_enabled: 0 });
    expect(scheduler['jobs'].has(1)).toBe(false);

    scheduler.syncJob({ id: 2, cron_expression: null, schedule_enabled: 1 });
    expect(scheduler['jobs'].has(2)).toBe(false);

    scheduler.removeJob(1);
    scheduler.stop();
  });

  it('nextRunTime respects the enabled flag and returns null for invalid expressions', () => {
    const scheduler = new InterestScheduler({ run: async () => {} });
    const from = new Date('2026-01-01T12:30:00Z');
    expect(scheduler.nextRunTime({ cron_expression: '* * * * *', schedule_enabled: 1 }, from)).not.toBeNull();
    expect(scheduler.nextRunTime({ cron_expression: '* * * * *', schedule_enabled: 0 }, from)).toBeNull();
    expect(scheduler.nextRunTime({ cron_expression: null, schedule_enabled: 1 }, from)).toBeNull();
    expect(scheduler.nextRunTime({ cron_expression: '99 * * * *', schedule_enabled: 1 }, from)).toBeNull();
    scheduler.stop();
  });
});
