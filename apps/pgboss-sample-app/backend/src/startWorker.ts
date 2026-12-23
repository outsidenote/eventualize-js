import type { PgBoss } from "pg-boss";
import { CALCULATE_BALANCE_QUEUE, FundsQueues } from "./domain/FundsQueues.js";
import type { FundsChangedJobData } from "./domain/FundsQueues.js";
import { processBalanceJob } from "./worker/processBalanceJob.js";
import type { BalanceJobDeps } from "./worker/processBalanceJob.js";

const DEFAULT_POLLING_SECONDS = 2;

export type StartWorkerDeps = BalanceJobDeps & {
  /** pg-boss idle poll, in seconds (min 0.5). Default 2 (as pg-boss). */
  pollingIntervalSeconds?: number;
  /** Test seam: replaces the job handler. Production code leaves it unset. */
  process?: typeof processBalanceJob;
};

/** Creates the queues, then runs the balance worker in this process, one job at a time. */
export async function startWorker(boss: PgBoss, deps: StartWorkerDeps): Promise<void> {
  const { pollingIntervalSeconds, process = processBalanceJob, ...jobDeps } = deps;
  await FundsQueues.ensure(boss);
  await boss.work<FundsChangedJobData>(
    CALCULATE_BALANCE_QUEUE,
    { pollingIntervalSeconds: pollingIntervalSeconds ?? DEFAULT_POLLING_SECONDS },
    async ([job]) => {
      await process({ id: job.id, retryCount: job.retryCount, data: job.data }, jobDeps);
    },
  );
}
