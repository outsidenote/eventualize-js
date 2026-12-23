import type { PgBoss } from "pg-boss";
import type { EvDbPgBossJobData } from "@eventualize/postgres-pgboss/EvDbPgBossJobData";
import type { AccountLeaderboardAdapter } from "../adapter.js";
import { LEADERBOARD_QUEUE } from "./LeaderboardQueues.js";

export { LEADERBOARD_QUEUE };

type FundsChangedJobData = EvDbPgBossJobData<
  "FundsChanged",
  {
    accountId: string;
    currentBalance: number;
    delta: number;
    currency: string;
    transactionId: string;
  }
>;

// The queue is created at startup by LeaderboardQueues.ensure(boss).
export async function registerLeaderboardWorker(
  boss: PgBoss,
  adapter: AccountLeaderboardAdapter,
): Promise<void> {
  await boss.work<FundsChangedJobData>(LEADERBOARD_QUEUE, async ([job]) => {
    const { payload } = job.data;
    await adapter({
      commandType: "UpdateAccountLeaderboard",
      accountId: payload.accountId,
      delta: payload.delta,
      currentBalance: payload.currentBalance,
      currency: payload.currency,
      transactionId: payload.transactionId,
    });
    console.log(
      `[Leaderboard/pgboss] account=${payload.accountId} balance=${payload.currentBalance}`,
    );
  });

  console.log(`[Leaderboard/pgboss] worker registered for ${LEADERBOARD_QUEUE}`);
}
