# @eventualize/postgres-pgboss

Native [pg-boss](https://github.com/timgit/pg-boss) sink for the
[eventualize-js](https://github.com/outsidenote/eventualize-js) Postgres adapter.
`store()` writes pg-boss jobs in the same transaction as the events. There is no outbox
row, no trigger and no relay.

Tested with pg-boss 12.38.0. `pg-boss` is a peer dependency (`^12.38.0`). Install it next to this package.

## Install

```bash
pnpm add @eventualize/postgres-pgboss @eventualize/postgres-storage-adapter @eventualize/relational-storage-adapter pg-boss
```

## Import

Import from the package root, or from one file:

```ts
// from the root
import { EvDbPgBossMessageSink, EvDbPgBossQueues } from "@eventualize/postgres-pgboss";

// or from one file
import { EvDbPgBossQueues } from "@eventualize/postgres-pgboss/EvDbPgBossQueues";
```

The root exports both classes, the two error classes and the public types. It needs a
version later than 9.1.0.

## Queue map

The key is the queue name and the message channel. The value is a pg-boss queue config
plus `orderBy`.

```ts
import { EvDbPgBossQueues } from "@eventualize/postgres-pgboss/EvDbPgBossQueues";

export const FundsQueues = EvDbPgBossQueues.define({
  funds: { policy: "key_strict_fifo", retryLimit: 3, orderBy: "stream" },
});
```

| Member | What it does |
| --- | --- |
| `createFromMetadata(metadata, messageType, payload, queue)` | Same arguments as `EvDbMessage.createFromMetadata`. `queue` is typed as the map keys. Returns an `EvDbMessage` with `channel = queue`. |
| `ensure(boss)` | Creates the queues that do not exist. Existing queues stay unchanged. Call it at startup. |
| `names` | The queue names. |
| `orderByOf(queue)` | The effective `EvDbPgBossOrderBy` of a queue. |

Use it in a stream factory:

```ts
.withMessages("FundsWithdrawal", (e, views, metadata) => [
  FundsQueues.createFromMetadata(metadata, "Withdraw", {
    withdrawAmount: e.amount,
    balanceAfter: views.balance,
  }, "funds"),
])
```

`orderBy` is `"stream"` or `"none"`. `"stream"` sets the job `singletonKey` to
`<streamType>:<streamId>`. It is allowed only with `key_strict_fifo` and `standard`
policies, and it is the default for them. For other policies it is `"none"`.
For per-stream order, use `orderBy: "stream"` on a `key_strict_fifo` queue. The
pg-boss fetch option `orderByCreatedOn` is deprecated and has no effect in 12.38.

## Sink

```ts
import { PgBoss } from "pg-boss";
import EvDbPostgresPrismaClientFactory from "@eventualize/postgres-storage-adapter/EvDbPostgresPrismaClientFactory";
import EvDbPostgresStorageAdapter from "@eventualize/postgres-storage-adapter/EvDbPostgresStorageAdapter";
import { EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss/EvDbPgBossMessageSink";

const boss = new PgBoss(url);
await boss.start();
await FundsQueues.ensure(boss);

const storage = new EvDbPostgresStorageAdapter(EvDbPostgresPrismaClientFactory.create(url), {
  messageSink: EvDbPgBossMessageSink.create(boss, [FundsQueues], {
    outboxChannels: ["risk"],
  }),
});
```

`EvDbPgBossMessageSink.create(boss, queueMaps, options?)` takes several queue maps. Two
maps with the same queue name make `create` throw.

| Option | Default | What it does |
| --- | --- | --- |
| `outboxChannels` | none | Channels that also go to the `outbox` table, for example for Debezium. |
| `alsoWriteOutbox` | `false` | Write an outbox row for every message. |

A channel can be a queue, an outbox channel, or both (a job and an outbox row).

## Errors

| Error | When |
| --- | --- |
| `EvDbPgBossUnroutedChannelError` | A message channel is neither a queue nor in `outboxChannels`. Has `channel` and `messageType`. `store()` writes nothing. |
| `EvDbPgBossJobNotInsertedError` | pg-boss inserted fewer jobs than sent (for example, a job id exists). Has `queue`, `expected` and `inserted`. |

Both reject `store()`, and the transaction rolls back.

## Job data

Every job has `data` of type `EvDbPgBossJobData<TType, TPayload>`:
`messageId`, `streamType`, `streamId`, `offset`, `eventType`, `channel`, `messageType`,
`traceparent?`, `tracestate?`, `capturedAt` (ISO string), `capturedBy`, `payload`.
The job `id` is a separate monotonic UUIDv7. It orders the jobs of one `store()` only on
`key_strict_fifo` queues. On `standard` queues it does not guarantee processing order.

```ts
import type { EvDbPgBossJobData } from "@eventualize/postgres-pgboss/EvDbPgBossJobData";

type FundsJob =
  | EvDbPgBossJobData<"Deposit", { depositAmount: number; balanceAfter: number }>
  | EvDbPgBossJobData<"Withdraw", { withdrawAmount: number; balanceAfter: number }>;

await boss.work<FundsJob>("funds", { localConcurrency: 4 }, async ([job]) => {
  // job.data.messageType narrows job.data.payload
});
```

## Things to know

- With a sink, `store()` uses a Prisma interactive transaction. Prisma's default
  timeout is 5 s. Raise it with `transactionOptions` on the `PrismaClient`.
- If a job insert fails, the transaction rolls back the events and earlier jobs.
- A queue that you delete while the app runs is not caught by the sink's cache check (pg-boss
  caches queues). pg-boss's foreign key from job to queue should reject the insert (at
  commit, if deferred), so `store()` fails and rolls back. Call `ensure()` at startup and
  do not delete live queues.

## Docs

[Native pg-boss sink guide](https://github.com/outsidenote/eventualize-js/blob/main/docs/guides/outbox.md#native-pg-boss-sink-postgres)

## License

ISC
