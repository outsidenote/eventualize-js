import type pg from "pg";
import type { AttemptOutcome, AttemptRecorder } from "../worker/AttemptRecorder.js";

/**
 * Creates the app schema and the `job_attempt` table. App data, not adapter schema,
 * so it is not a Prisma migration. Safe to call on every start.
 */
export async function ensureAttemptTable(pool: pg.Pool): Promise<void> {
  await pool.query("CREATE SCHEMA IF NOT EXISTS pgboss_sample");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pgboss_sample.job_attempt (
      job_id uuid NOT NULL,
      attempt int NOT NULL,
      account_id text NOT NULL,
      source_offset bigint NOT NULL,
      started_at timestamptz NOT NULL,
      ended_at timestamptz NULL,
      outcome text NULL,
      error text NULL,
      PRIMARY KEY (job_id, attempt)
    )
  `);
}

/** Writes one `job_attempt` row per worker attempt. Times come from the database clock. */
export class PgAttemptRecorder implements AttemptRecorder {
  constructor(private readonly pool: pg.Pool) {}

  async start(a: {
    jobId: string;
    attempt: number;
    accountId: string;
    sourceOffset: number;
  }): Promise<void> {
    // A re-run of the same attempt number (for example after a crash) starts the row again.
    await this.pool.query(
      `INSERT INTO pgboss_sample.job_attempt (job_id, attempt, account_id, source_offset, started_at)
       VALUES ($1, $2, $3, $4, clock_timestamp())
       ON CONFLICT (job_id, attempt) DO UPDATE
       SET started_at = EXCLUDED.started_at, ended_at = NULL, outcome = NULL, error = NULL`,
      [a.jobId, a.attempt, a.accountId, a.sourceOffset],
    );
  }

  async end(
    jobId: string,
    attempt: number,
    outcome: AttemptOutcome,
    error?: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE pgboss_sample.job_attempt
       SET ended_at = clock_timestamp(), outcome = $3, error = $4
       WHERE job_id = $1 AND attempt = $2`,
      [jobId, attempt, outcome, error ?? null],
    );
  }
}
