import type { PgBoss } from "pg-boss";
import { CALCULATE_BALANCE_QUEUE, FundsQueues } from "./domain/FundsQueues.js";
import type { FundsChangedJobData } from "./domain/FundsQueues.js";
import { processBalanceJob } from "./worker/processBalanceJob.js";
import type { BalanceJobDeps } from "./worker/processBalanceJob.js";

const DEFAULT_POLLING_SECONDS = 2;
/** Jobs run at once in this process. `key_strict_fifo` still runs one job per account at a time. */
const LOCAL_CONCURRENCY = 4;

export type StartWorkerDeps = BalanceJobDeps & {
  /** pg-boss idle poll, in seconds (min 0.5). Default 2 (as pg-boss). */
  pollingIntervalSeconds?: number;
  /** Test seam: replaces the job handler. Production code leaves it unset. */
  handler?: typeof processBalanceJob;
};

/**
 * Creates the queues, then runs the balance worker in this process. Different accounts run in
 * parallel; jobs of one account run in order.
 */
export async function startWorker(boss: PgBoss, deps: StartWorkerDeps): Promise<void> {
  const { pollingIntervalSeconds, handler = processBalanceJob, ...jobDeps } = deps;
  await FundsQueues.ensure(boss);
  await boss.work<FundsChangedJobData>(
    CALCULATE_BALANCE_QUEUE,
    {
      pollingIntervalSeconds: pollingIntervalSeconds ?? DEFAULT_POLLING_SECONDS,
      localConcurrency: LOCAL_CONCURRENCY,
    },
    async ([job]) => {
      await handler({ id: job.id, retryCount: job.retryCount, data: job.data }, jobDeps);
    },
  );
}
