import { EvDbPgBossQueues } from "@eventualize/postgres-pgboss/EvDbPgBossQueues";

export const LEADERBOARD_QUEUE = "event.FundsChanged.UpdateAccountLeaderboard";

export const LeaderboardQueues = EvDbPgBossQueues.define({
  [LEADERBOARD_QUEUE]: { policy: "standard" },
});
