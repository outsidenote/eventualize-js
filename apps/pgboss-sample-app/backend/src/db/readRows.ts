import type pg from "pg";
import { CALCULATE_BALANCE_QUEUE } from "../domain/FundsQueues.js";
import type { AttemptRow, EventRow, JobRow } from "../timeline/types.js";
import {
  RowParseError,
  bool,
  date,
  dateOrNull,
  int,
  isBalanceCalculated,
  isFundsPayload,
  jobState,
  outcomeOrNull,
  str,
  strOrNull,
} from "./parse.js";
import type { SqlRow } from "./parse.js";

function toEventRow(row: SqlRow): EventRow {
  const streamType = str(row, "stream_type");
  const eventType = str(row, "event_type");
  const payload: unknown = row["payload"];
  const base = { offset: int(row, "offset"), eventType, storedAt: date(row, "stored_at") };
  if (streamType === "funds-stream" && isFundsPayload(payload)) {
    return { ...base, streamType, payload };
  }
  if (streamType === "account-balance" && isBalanceCalculated(payload)) {
    return { ...base, streamType, payload };
  }
  throw new RowParseError("payload", payload);
}

/** Events of both streams of one account, oldest first. */
export async function readEventRows(pool: pg.Pool, accountId: string): Promise<EventRow[]> {
  const { rows } = await pool.query<SqlRow>(
    `SELECT stream_type, "offset", event_type, stored_at, payload
     FROM events
     WHERE stream_id = $1 AND stream_type IN ('funds-stream', 'account-balance')
     ORDER BY stored_at, stream_type DESC, "offset"`,
    [accountId],
  );
  return rows.map(toEventRow);
}

const toJobRow = (row: SqlRow): JobRow => ({
  id: str(row, "id"),
  state: jobState(row, "state"),
  createdOn: date(row, "created_on"),
  retryCount: int(row, "retry_count"),
  sourceOffset: int(row, "source_offset"),
});

const JOB_COLUMNS = `id::text AS id, state::text AS state, created_on, retry_count,
  (data->>'offset')::int AS source_offset`;

/** pg-boss jobs of one account on the balance queue, oldest first. */
export async function readJobRows(pool: pg.Pool, accountId: string): Promise<JobRow[]> {
  const { rows } = await pool.query<SqlRow>(
    `SELECT ${JOB_COLUMNS}
     FROM pgboss.job
     WHERE name = $1 AND data->>'streamId' = $2
     ORDER BY created_on, id`,
    [CALCULATE_BALANCE_QUEUE, accountId],
  );
  return rows.map(toJobRow);
}

/** One balance-queue job by id, or `null`. */
export async function readJob(pool: pg.Pool, jobId: string): Promise<JobRow | null> {
  const { rows } = await pool.query<SqlRow>(
    `SELECT ${JOB_COLUMNS} FROM pgboss.job WHERE name = $1 AND id = $2::uuid`,
    [CALCULATE_BALANCE_QUEUE, jobId],
  );
  return rows.length === 0 ? null : toJobRow(rows[0]);
}

const toAttemptRow = (row: SqlRow): AttemptRow => ({
  jobId: str(row, "job_id"),
  attempt: int(row, "attempt"),
  startedAt: date(row, "started_at"),
  endedAt: dateOrNull(row, "ended_at"),
  outcome: outcomeOrNull(row, "outcome"),
  error: strOrNull(row, "error"),
});

/** Worker attempts of one account, oldest first. */
export async function readAttemptRows(pool: pg.Pool, accountId: string): Promise<AttemptRow[]> {
  const { rows } = await pool.query<SqlRow>(
    `SELECT job_id::text AS job_id, attempt, started_at, ended_at, outcome, error
     FROM pgboss_sample.job_attempt
     WHERE account_id = $1
     ORDER BY started_at, job_id, attempt`,
    [accountId],
  );
  return rows.map(toAttemptRow);
}

export type AccountSummary = { id: string; balance: number | null; stuck: boolean };

/**
 * Every account with a funds event. `stuck` is true when one of its jobs is `failed`,
 * which blocks its key on the `key_strict_fifo` queue. `balance` comes from
 * `readBalance` (the `Balance` view), never from SQL.
 */
export async function listAccounts(
  pool: pg.Pool,
  readBalance: (accountId: string) => Promise<number | null>,
): Promise<AccountSummary[]> {
  const { rows } = await pool.query<SqlRow>(
    `SELECT a.stream_id AS id,
       EXISTS (
         SELECT 1 FROM pgboss.job j
         WHERE j.name = $1 AND j.data->>'streamId' = a.stream_id AND j.state = 'failed'
       ) AS stuck
     FROM (SELECT DISTINCT stream_id FROM events WHERE stream_type = 'funds-stream') a
     ORDER BY a.stream_id`,
    [CALCULATE_BALANCE_QUEUE],
  );
  return Promise.all(
    rows.map(async (row) => {
      const id = str(row, "id");
      return { id, balance: await readBalance(id), stuck: bool(row, "stuck") };
    }),
  );
}
