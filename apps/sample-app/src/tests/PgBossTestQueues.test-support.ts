import { EvDbPgBossQueues } from "@eventualize/postgres-pgboss/EvDbPgBossQueues";

/** Queue names start with "it-" so they cannot clash with queues of other tests. */
export const PgBossTestQueues = EvDbPgBossQueues.define({
  "it-funds": { policy: "key_strict_fifo" },
  "it-order": { policy: "key_strict_fifo", retryLimit: 1, retryDelay: 0 },
  /** "short" has a unique index on (name, singleton_key) for queued jobs, so a second queued job is dropped by ON CONFLICT. */
  "it-short": { policy: "short" },
});

/** Routed by the sink, but the tests never call `ensure()` on it, so the queue does not exist in pg-boss. */
export const PgBossNeverCreatedQueues = EvDbPgBossQueues.define({
  "it-missing": { policy: "standard" },
});
