# ADR 0006 — Native pg-boss sink for the Postgres adapter

**Status:** Accepted
**Date:** 2026-12-22

## Context

`store()` writes outbox messages to the `outbox` table. To get them into
pg-boss, users install a trigger that copies each row into `pgboss.job`. When
pg-boss is the goal, the outbox table is an extra block, and the trigger writes
to pg-boss internal tables.

We want `store()` to write pg-boss jobs in the same transaction as the events.
Both commit or both roll back. Anti-goals: no change to `@eventualize/types` or
`@eventualize/core`, no change to the default write path, no raw SQL into pg-boss
tables, and no message that goes nowhere without an error.

Design spec: [`docs/superpowers/specs/2026-12-22-pgboss-native-sink-design.md`](../superpowers/specs/2026-12-22-pgboss-native-sink-design.md).

## Decision

- **D1 TypeScript API.** Routing is code, not YAML or another config file.
- **D2 Open/closed.** Postgres only, added by extension. `types` and `core` do not
  change. `relational-storage-adapter` gets a generic extension point,
  `EvDbPrismaMessageSink`, with no pg-boss code. `EvDbPostgresStorageAdapter`
  takes it as `messageSink`.
- **D3 Routing key is the message `channel`.** `shardName` stays unused.
- **D4 A routed message skips the outbox.** `alsoWriteOutbox` defaults to `false`.
- **D5 An unrouted channel fails `store()`.** A channel that is neither a queue
  nor in `outboxChannels` throws `EvDbPgBossUnroutedChannelError`. The
  transaction rolls back.
- **D6 A missing queue fails `store()`.** The transaction rolls back. See the
  limit below.
- **D7 A separate package.** `@eventualize/postgres-pgboss`. Only it depends on
  `pg-boss`, as a peer dependency (`^12.38.0`, see ADR 0004). The user passes
  in their own `PgBoss` instance, so the app and the sink share one copy.
- **D8 Ship the sink, the typed queue map and `EvDbPgBossJobData`.** No worker
  wrapper. Workers use the pg-boss API.
- **D9 Typed queue map.** `EvDbPgBossQueues.define` and `createFromMetadata`
  return a plain `EvDbMessage`. We rejected prototype patching of `EvDbMessage`
  and a generic channel type in core.
- **D10 Mixed routing.** `outboxChannels` sends chosen channels to the outbox.
  A channel can be in both the queue map and `outboxChannels`. `alsoWriteOutbox: true`
  writes an outbox row for every message.

How jobs are written: `boss.insert(queue, jobs, { db, returnId: true })`, with a
`db` bound to the Prisma interactive transaction. This is public pg-boss API. We
rejected raw `INSERT INTO pgboss.job` and the trigger.

Order: each job gets a monotonic UUIDv7 `id` in append order, because all jobs of
one transaction share `created_on`. This gives per-stream order only on
`key_strict_fifo` queues. On `standard` queues the ids do not guarantee processing
order. `orderBy: "stream"` sets `singletonKey` to `<streamType>:<streamId>`. The type allows it only on `key_strict_fifo` and
`standard` queues. After each insert, the sink compares the returned ids with the
jobs sent, because pg-boss uses `ON CONFLICT DO NOTHING`. A shortfall throws
`EvDbPgBossJobNotInsertedError`.

## Consequences

- Without a sink, nothing changes: the batch `$transaction([...])` stays.
- With a sink, `store()` holds one connection for the whole interactive
  transaction. Prisma's default timeout for it is 5 s. Raise it with
  `transactionOptions` on the `PrismaClient`.
- If a job insert fails, the surrounding transaction rolls back earlier job inserts.
  The sink relies on the caller's rollback.
- `boss.insert` reads queue settings through pg-boss's own pool, outside our
  transaction. It throws `Queue <name> does not exist` only on a cache miss. A queue
  deleted while the app runs is not caught by this check. The job table has a foreign
  key `job.name` to `queue(name)` (`ON DELETE RESTRICT`), so the insert should be
  rejected by it (at commit, if pg-boss created it as deferred) and `store()` fails and
  rolls back. Call `ensure()` at startup and do not delete live queues.
- A stream factory that imports a queue map is meant for the Postgres adapter.
- `tx.$queryRawUnsafe` returns untyped rows. The conversion to pg-boss's `{ rows }`
  sits in one small function.
- Tested against pg-boss 12.38.0. The package depends on `pg-boss` `^12.38.0`.
- Releases: minor for `relational-storage-adapter` and `postgres-storage-adapter`,
  first release for `postgres-pgboss`. No breaking change.
