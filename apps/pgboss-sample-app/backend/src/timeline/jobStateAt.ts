import type { AttemptRow, JobRow, JobStateAt } from "./types.js";

/**
 * The state of `job` as of time `at`, from its attempt rows.
 * Returns `null` before the job was created.
 */
export function jobStateAt(job: JobRow, attempts: AttemptRow[], at: Date): JobStateAt | null {
  const atMs = at.getTime();
  if (atMs < job.createdOn.getTime()) return null;

  const own = attempts.filter((a) => a.jobId === job.id);
  const started = own.filter((a) => a.startedAt.getTime() <= atMs);
  if (started.length === 0) return "created";

  const latest = started.reduce((x, y) => (y.attempt > x.attempt ? y : x));
  const hasLater = own.some((a) => a.attempt > latest.attempt);
  const jobFinished = job.state === "completed" || job.state === "failed";

  if (latest.endedAt === null) {
    // Never ended: the worker died mid-attempt if the job finished without a later attempt.
    return !hasLater && jobFinished ? "interrupted" : "active";
  }
  if (latest.endedAt.getTime() > atMs) return "active";
  if (latest.outcome === "succeeded" || latest.outcome === "skipped") return "completed";
  return job.state === "failed" && !hasLater ? "failed" : "waitingRetry";
}
