import { EvDbPgBossQueues } from "@eventualize/postgres-pgboss/EvDbPgBossQueues";
import type { EvDbPgBossJobData } from "@eventualize/postgres-pgboss/EvDbPgBossJobData";
import type { FundsChangedPayload } from "./events.js";

export const CALCULATE_BALANCE_QUEUE = "event.FundsChanged.CalculateBalance";

export const FundsQueues = EvDbPgBossQueues.define({
  [CALCULATE_BALANCE_QUEUE]: {
    policy: "key_strict_fifo",
    retryLimit: 3,
    // An attempt cut off by a hard kill stays `active` (and blocks its account) until it expires.
    // 60 s, not the pg-boss default of 900 s.
    expireInSeconds: 60,
    orderBy: "stream",
  },
});

export type FundsChangedJobData = EvDbPgBossJobData<"FundsChanged", FundsChangedPayload>;
