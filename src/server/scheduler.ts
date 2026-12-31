import { Cron } from 'croner';

export type RunFn = (interestId: number) => Promise<void>;

/**
 * Per-key in-memory run lock. While a run for a key is in flight, further
 * invocations for the same key are skipped (resolved without executing).
 * The lock is always released again, even when the run throws.
 */
const activeRuns = new Map<string, Promise<void>>();

export async function runWithLock(key: string, fn: () => Promise<void>): Promise<void> {
  const active = activeRuns.get(key);
  if (active) {
    return; // an overlapping run is already in flight for this key
  }
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  activeRuns.set(key, done);
  try {
    await fn();
  } finally {
    release();
    if (activeRuns.get(key) === done) {
      activeRuns.delete(key);
    }
  }
}

/**
 * In-memory cron scheduler for research interests.
 *
 * Jobs are only created for interests that have a cron expression and are
 * enabled. `syncJob` is called on boot and whenever an interest's schedule
 * is created, edited or deleted. The timer for a job is not started unless
 * `start` is called (production boot), so unit tests can sync and compute
 * next run times without background timers running.
 */
export class InterestScheduler {
  private runFn: RunFn;
  private jobs = new Map<number, Cron>();

  constructor(opts: { run: RunFn }) {
    this.runFn = opts.run;
  }

  /**
   * Reconcile the in-memory job for one interest with the stored row.
   * Stops and removes the job when the schedule is cleared or disabled.
   */
  syncJob(interest: { id: number; cron_expression: string | null; schedule_enabled: number | null }): void {
    const existing = this.jobs.get(interest.id);
    const wanted = Boolean(interest.cron_expression && interest.schedule_enabled);
    if (!wanted) {
      if (existing) {
        existing.stop();
        this.jobs.delete(interest.id);
      }
      return;
    }
    if (existing) {
      // Schedule changed: recreate so the new expression takes effect.
      existing.stop();
      this.jobs.delete(interest.id);
    }
    const expression = interest.cron_expression!;
    const job = new Cron(expression, {
      protect: true,
      catch: true,
    }, () => {
      return runWithLock(`interest:${interest.id}`, () => this.runFn(interest.id));
    });
    this.jobs.set(interest.id, job);
  }

  /** Remove any job for this interest (e.g. the interest was deleted). */
  removeJob(interestId: number): void {
    const job = this.jobs.get(interestId);
    if (job) {
      job.stop();
      this.jobs.delete(interestId);
    }
  }

  /** Next run time for an interest's stored expression, or null. */
  nextRunTime(interest: { cron_expression: string | null; schedule_enabled: number | null }, from?: Date): Date | null {
    if (!interest.cron_expression || !interest.schedule_enabled) {
      return null;
    }
    try {
      return new Cron(interest.cron_expression).nextRun(from ?? undefined);
    } catch {
      return null;
    }
  }

  /** Start all currently-registered jobs (call once on server boot). */
  start(): void {
    for (const job of this.jobs.values()) {
      if (!job.isStopped()) {
        job.schedule();
      }
    }
  }

  /** Stop all jobs and clear the map (call on shutdown / in tests). */
  stop(): void {
    for (const job of this.jobs.values()) {
      job.stop();
    }
    this.jobs.clear();
  }
}
