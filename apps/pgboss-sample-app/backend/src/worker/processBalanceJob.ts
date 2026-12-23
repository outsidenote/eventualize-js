import AccountBalanceStreamFactory from "../domain/AccountBalanceStreamFactory.js";
import type { FundsChangedJobData } from "../domain/FundsQueues.js";
import type { SettingsStore } from "../settings.js";
import type { SampleStorage } from "../storage.js";
import type { AttemptOutcome, AttemptRecorder } from "./AttemptRecorder.js";

export type BalanceJob = { id: string; retryCount: number; data: FundsChangedJobData };

export type BalanceJobDeps = {
  storage: SampleStorage;
  settings: SettingsStore;
  attempts: AttemptRecorder;
  sleep: (ms: number) => Promise<void>;
};

/** Rounds to cents, so float sums do not drift (0.1 + 0.2 is 0.3, not 0.30000000000000004). */
const toCents = (x: number): number => Math.round(x * 100) / 100;

/** Turns one FundsChanged job into a BalanceCalculated event on the account-balance stream. */
export async function processBalanceJob(
  job: BalanceJob,
  deps: BalanceJobDeps,
): Promise<AttemptOutcome> {
  const { storage, settings, attempts, sleep } = deps;
  const { data } = job;
  const attempt = job.retryCount + 1;
  await attempts.start({
    jobId: job.id,
    attempt,
    accountId: data.payload.accountId,
    sourceOffset: data.offset,
  });
  let outcome: AttemptOutcome = "skipped";
  try {
    await sleep(settings.get().workerDelayMs);
    if (settings.takeFailNext()) {
      throw new Error("forced failure (fail next job)");
    }
    const stream = await AccountBalanceStreamFactory.get(data.payload.accountId, storage, storage);
    const prev = stream.views.Balance;
    if (data.offset > prev.lastSourceOffset) {
      stream.appendEventBalanceCalculated({
        amount: toCents(prev.amount + data.payload.delta),
        delta: data.payload.delta,
        currency: "USD",
        sourceOffset: data.offset,
      });
      await stream.store();
      outcome = "succeeded";
    }
  } catch (err) {
    try {
      await attempts.end(
        job.id,
        attempt,
        "failed",
        err instanceof Error ? err.message : String(err),
      );
    } catch {
      // Recording failed too: keep the original error.
    }
    throw err;
  }
  await attempts.end(job.id, attempt, outcome);
  return outcome;
}
