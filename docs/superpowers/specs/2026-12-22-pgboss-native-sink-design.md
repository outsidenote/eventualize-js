# Design: native pg-boss delivery for the Postgres provider

Status: **approved by the owner** (2026-12-22). D10 added at approval.

## 1. Intent

Today, `store()` writes outbox messages to the `outbox` table. To get them into
pg-boss, users install a trigger ([docs/guides/outbox.md](../../guides/outbox.md))
that copies each row into `pgboss.job`. When pg-boss is the goal, the outbox
table is an extra block that does nothing useful.

With the Postgres provider, `store()` should write pg-boss jobs directly, in the
same transaction as the events. There is no outbox row, no trigger and no relay.

## 2. Goals, non-goals, anti-goals

Goals:

- Events map to pg-boss jobs in the same transaction as `store()`. Both commit
  or both roll back.
- The mapping uses the same pattern as the outbox: `withMessages` plus a
  `createFromMetadata` factory.
- IntelliSense for queue names. A wrong queue name is a compile error.
- Per-stream order on `key_strict_fifo` queues, also inside one `store()`.

Non-goals:

- MySQL and DynamoDB support.
- A worker wrapper. Workers use the pg-boss API directly.
- Inferring the worker's job type from the stream factory type (possible later).

Anti-goals (a failure even if it works):

- Any change to `@eventualize/types` or `@eventualize/core`.
- Any change to the default write path when no sink is set up.
- Writing to pg-boss internal tables (`pgboss.job`, `pgboss.queue`) with raw SQL.
- A message that silently goes nowhere, or silently goes to `outbox`.

## 3. Decisions made with the owner

| # | Decision |
| --- | --- |
| D1 | TypeScript API, not YAML or another config file. |
| D2 | Open/closed: Postgres only, added by extension. Core does not change. |
| D3 | Routing key is the message `channel`. `shardName` stays unused. |
| D4 | A routed message skips the outbox. `alsoWriteOutbox` defaults to `false`. The user can opt in. |
| D5 | A message whose channel has no queue in the map fails `store()`. The transaction rolls back. |
| D6 | A queue that is in the map but does not exist in pg-boss fails `store()`. The transaction rolls back. |
| D7 | A separate package: `@eventualize/postgres-pgboss`. Only it depends on `pg-boss`. |
| D8 | Ship the sink, the typed queue map and the `EvDbPgBossJobData` type. No worker wrapper. |
| D9 | Message factory pattern: a typed queue map (`EvDbPgBossQueues.define`) with `createFromMetadata`. No prototype patching of `EvDbMessage`. |
| D10 | Mixed routing: the sink option `outboxChannels: string[]` lists channels that go to `outbox`. A channel can be in the queue map, in `outboxChannels`, or in both (then it gets a job and an outbox row). A channel in neither fails `store()` (D5). `alsoWriteOutbox: true` stays as a shortcut that writes an outbox row for every message. |

## 4. Approaches considered

**Where the routing lives (D1, D2):**

| Approach | Trade-off | Result |
| --- | --- | --- |
| Routing on the Postgres adapter, mapping in `withMessages` | Core does not change. Only the Postgres package knows pg-boss. | **Picked** |
| `.withPgBossJobs(...)` on the stream factory builder | Changes core, and ties domain code to one store | Dropped |
| YAML config | No types, and a new config layer | Dropped |

**How producers name the queue with IntelliSense (D9):**

| Approach | Trade-off | Result |
| --- | --- | --- |
| Typed queue map: `FundsQueues.createFromMetadata(..., "funds")` returns a plain `EvDbMessage` | Core does not change. The factory module imports the map from `@eventualize/postgres-pgboss`, so that factory is now meant for Postgres. | **Picked** |
| Prototype patching plus module augmentation of `EvDbMessage` | Changes a shared class for every caller. The method exists only if the import ran first. | Dropped |
| A generic channel type on `EvDbMessage` in core | Changes core | Dropped |

**How jobs are written:**

| Approach | Trade-off | Result |
| --- | --- | --- |
| `boss.insert(queue, jobs, { db })` with a `db` bound to the Prisma transaction | Public pg-boss API. Needs an interactive transaction. | **Picked** |
| Raw `INSERT INTO pgboss.job` | Couples to internals (anti-goal) | Dropped |
| Trigger on `outbox` (today's guide) | Keeps the outbox block | Dropped (the guide stays as is) |

## 5. Public API

### 5.1 Queue map (new, `@eventualize/postgres-pgboss`)

```ts
// funds/FundsQueues.ts
import { EvDbPgBossQueues } from "@eventualize/postgres-pgboss/EvDbPgBossQueues";

export const FundsQueues = EvDbPgBossQueues.define({
  // key = queue name = message channel. Value = pg-boss queue options + orderBy.
  funds: { policy: "key_strict_fifo", retryLimit: 3, orderBy: "stream" },
});
```

`FundsQueues` offers:

| Member | What it does |
| --- | --- |
| `createFromMetadata(metadata, messageType, payload, queue)` | Same arguments as `EvDbMessage.createFromMetadata`. `queue` is typed as the map's keys. Returns a plain `EvDbMessage` with `channel = queue`. |
| `ensure(boss)` | Calls `boss.createQueue` for each queue that does not exist. |
| `names` | The queue names, read-only. |

`orderBy: "stream"` (default) sets the job's `singletonKey` to
`<streamType>:<streamId>`. This keeps order per stream on `key_strict_fifo`
queues.

### 5.2 Stream factory (only the import and the factory call change)

```ts
.withMessages("FundsWithdrawal", (e, views, metadata) => [
  FundsQueues.createFromMetadata(metadata, "Withdraw", {
    withdrawAmount: e.amount,    // event field, renamed
    balanceAfter: views.balance, // view state, renamed
  }, "funds"),                   // IntelliSense lists only "funds"
])
```

The producer gets the event payload, the state of every view after this event,
and the metadata. This is unchanged from today.

### 5.3 Wiring

```ts
import { PgBoss } from "pg-boss";
import EvDbPostgresPrismaClientFactory from "@eventualize/postgres-storage-adapter/EvDbPostgresPrismaClientFactory";
import EvDbPostgresStorageAdapter from "@eventualize/postgres-storage-adapter/EvDbPostgresStorageAdapter";
import { EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss/EvDbPgBossMessageSink";
import { FundsQueues } from "../funds/FundsQueues.js";

export const boss = new PgBoss(url);
await boss.start();
await FundsQueues.ensure(boss);

export const storage = new EvDbPostgresStorageAdapter(EvDbPostgresPrismaClientFactory.create(url), {
  messageSink: EvDbPgBossMessageSink.create(boss, [FundsQueues], {
    outboxChannels: ["risk"], // optional (D10): these channels go to the outbox table, e.g. for Debezium/Kafka
    alsoWriteOutbox: false,   // default: no outbox row for queue-routed messages
  }),
});
```

`EvDbPgBossMessageSink.create` accepts several queue maps, for example one per
stream factory. Two maps with the same queue name make `create` throw.

### 5.4 Worker

```ts
import type { EvDbPgBossJobData } from "@eventualize/postgres-pgboss/EvDbPgBossJobData";

type FundsJob =
  | EvDbPgBossJobData<"Deposit", { depositAmount: number; currency: string; balanceAfter: number }>
  | EvDbPgBossJobData<"Withdraw", { withdrawAmount: number; currency: string; balanceAfter: number }>;

await boss.work<FundsJob>("funds", { localConcurrency: 4 }, async ([job]) => {
  switch (job.data.messageType) {
    case "Deposit": /* job.data.payload.depositAmount */ break;
    case "Withdraw": /* job.data.payload.withdrawAmount */ break;
  }
});
```

`EvDbPgBossJobData<TType, TPayload>` has these fields: `messageId`, `streamType`,
`streamId`, `offset`, `eventType`, `channel`, `messageType`, `traceparent?`,
`tracestate?`, `capturedAt` (ISO string), `capturedBy`, `payload`. The job's
own pg-boss `id` is a separate UUIDv7 (see 6.3). `withLinkedSpan` from the
outbox guide works on `job.data` unchanged.

## 6. Behavior

### 6.1 `store()` with a sink

In one interactive Prisma transaction:

1. Insert the events (as today; optimistic concurrency as today).
2. Check every message: its channel must be a queue in the sink's maps or in
   `outboxChannels`, or throw `EvDbPgBossUnroutedChannelError` (D5, D10).
3. Group the queue-routed messages by queue, keeping append order. For each queue, call
   `boss.insert(queue, jobs, { db, returnId: true })`. A missing queue throws (D6).
4. Compare the returned ids with the jobs sent. If fewer came back, throw
   `EvDbPgBossJobNotInsertedError`. pg-boss inserts with `ON CONFLICT DO NOTHING`,
   so a unique-index conflict drops a job with no error. This check turns that
   into a failure (anti-goal: no silent loss). *(Builder check; my call.)*
5. Insert outbox rows for messages whose channel is in `outboxChannels`, or
   for every message when `alsoWriteOutbox` is `true`.

Any throw rolls back the whole transaction. `store()` returns the same
`StreamStoreAffected` as today, counting messages by type.

### 6.2 `store()` without a sink

Unchanged: the batch `$transaction([saveEvents, saveMessages])`.

### 6.3 Order

Facts checked in the pg-boss **12.38.0** source (the version the workspace
installs; pin `pg-boss` to `^12.38.0`):

- `boss.insert(name, jobs, { db, returnId })` runs its SQL through `db.executeSql`,
  so it runs inside our transaction. Each job accepts its own `id`. A duplicate
  `id` in one batch throws.
- The job's `created_on` is `now()`, the same for every job in one transaction.
- On a `key_strict_fifo` queue, the head job of each `singleton_key` is picked
  by `state DESC, created_on, id` (`plans.js:2441`). So `id` breaks ties.

So the sink gives each job an `id` that is a UUIDv7, made in append order. It
must increase strictly within one process (monotonic). Across `store()` calls
of one stream, optimistic concurrency orders the transactions.

`orderBy: "stream"` is allowed only on `key_strict_fifo` and `standard`
queues. The map's option type enforces this. On `short`, `singleton`, `stately`
and `exclusive`, a unique index on `singleton_key` would reject the second job
of a stream. *(Builder check; my call.)*

## 7. Changes by package

| Package | Change |
| --- | --- |
| `types`, `core` | None. |
| `relational-storage-adapter` | Protected extension point, generic, no pg-boss code: `EvDbPrismaMessageSink { write(tx, messages): Promise<ReadonlyArray<EvDbMessage>> }`. `write` returns the messages the adapter must also write to `outbox` (empty by default). With a sink: interactive transaction as in 6.1. Without: today's path. |
| `postgres-storage-adapter` | New `EvDbPostgresStorageAdapter` (subclass, `kind: "postgres"`) with the `messageSink` option. No `pg-boss` dependency. |
| `postgres-pgboss` (new) | `EvDbPgBossQueues`, `EvDbPgBossMessageSink`, `EvDbPgBossJobData`, `EvDbPgBossUnroutedChannelError`, `EvDbPgBossJobNotInsertedError`. Depends on `pg-boss` and `postgres-storage-adapter` (`workspace:^`). README. |
| `apps/e2e/funds` | Move the pg-boss slice to the sink. Remove its trigger. Its `FundsChanged` message feeds both pg-boss and Kafka (Debezium reads `outbox`), so put that channel in the queue map **and** in `outboxChannels`. Change the worker's job type to `EvDbPgBossJobData` (it reads `metadata.outboxId` today). |
| Tests | Unit tests for the queue map and the sink. Postgres integration tests (see 8). |
| Docs | `outbox.md`: new section "Native pg-boss sink (Postgres)" before the trigger option. Adapter READMEs. ADR `docs/adr/0006-native-pgboss-sink.md`. `docs/README.md` and `llms.txt` if a doc is added. |
| Release | Changesets: minor for `relational-storage-adapter` and `postgres-storage-adapter`, initial release for `postgres-pgboss`. No breaking change. |

## 8. Tests that prove it

- Event and job commit together. A throw in the sink leaves no event and no job.
- Unrouted channel: `store()` throws `EvDbPgBossUnroutedChannelError`. Nothing is written.
- Missing queue: `store()` throws. Nothing is written.
- Type test: `orderBy: "stream"` on a `singleton` queue is a compile error.
- `alsoWriteOutbox: false`: no outbox row. `true`: an outbox row and a job.
- `outboxChannels`: a channel only there gets an outbox row and no job. A
  channel in both lists gets a job and an outbox row.
- Order: 3 streams × 10 messages, one `store()` each, `localConcurrency: 4`,
  random delays, one failed and retried job. Each stream is handled in order.
- No sink: the existing Postgres and MySQL suites pass unchanged.
- Type test: `createFromMetadata(..., "fundz")` is a compile error.

## 9. Risks

- **Hot path.** An interactive transaction holds one connection for the whole
  `store()`. This applies only with a sink. Measure it against the batch path.
- **pg-boss queue cache.** `boss.insert` reads queue settings through pg-boss's
  own pool, outside our transaction. It throws `Queue <name> does not exist` only
  on a cache miss (`manager.js:1044-1056`). A queue deleted while the process
  runs is not detected (pg-boss 12.38 joins the queue table with `LEFT JOIN`).
  Known limitation: deleting a live queue is an operator action.
- **Type seam.** `tx.$queryRawUnsafe` returns untyped rows. Keep the conversion
  to pg-boss's `{ rows }` in one small typed function.

## 10. Full sample: deposit and withdraw

A bank account. Each deposit and each withdrawal sends a job to the `funds`
queue. The worker handles one account's jobs in order.

```ts
// FundsStream/FundsEvents/FundsDeposited.ts
export type FundsDeposited = { readonly amount: number; readonly Currency: string };

// FundsStream/FundsEvents/FundsWithdrawal.ts
export type FundsWithdrawal = { readonly amount: number; readonly Currency: string };
```

```ts
// FundsStream/FundsQueues.ts  (new: the typed queue map)
import { EvDbPgBossQueues } from "@eventualize/postgres-pgboss/EvDbPgBossQueues";

export const FundsQueues = EvDbPgBossQueues.define({
  funds: { policy: "key_strict_fifo", retryLimit: 3, orderBy: "stream" },
});
```

```ts
// FundsStream/FundsStreamFactory.ts  (changed: FundsQueues.createFromMetadata)
import { StreamFactoryBuilder } from "@eventualize/core/factories/StreamFactoryBuilder";
import { FundsQueues } from "./FundsQueues.js";
import type { FundsDeposited } from "./FundsEvents/FundsDeposited.js";
import type { FundsWithdrawal } from "./FundsEvents/FundsWithdrawal.js";

const FundsStreamFactory = new StreamFactoryBuilder("funds-stream")
  .withEvent("FundsDeposited").asType<FundsDeposited>()
  .withEvent("FundsWithdrawal").asType<FundsWithdrawal>()
  .withView("balance", 0, {
    FundsDeposited: (state, e) => state + e.amount,
    FundsWithdrawal: (state, e) => state - e.amount,
  })
  .withMessages("FundsDeposited", (e, views, metadata) => [
    FundsQueues.createFromMetadata(metadata, "Deposit", {
      depositAmount: e.amount,
      currency: e.Currency,
      balanceAfter: views.balance,
    }, "funds"),
  ])
  .withMessages("FundsWithdrawal", (e, views, metadata) => [
    FundsQueues.createFromMetadata(metadata, "Withdraw", {
      withdrawAmount: e.amount,
      currency: e.Currency,
      balanceAfter: views.balance,
    }, "funds"),
  ])
  .build();

export default FundsStreamFactory;
export type FundsStreamType = typeof FundsStreamFactory.StreamType;
```

```ts
// infrastructure/storage.ts  (new: adapter with the pg-boss sink)
import { PgBoss } from "pg-boss";
import EvDbPostgresPrismaClientFactory from "@eventualize/postgres-storage-adapter/EvDbPostgresPrismaClientFactory";
import EvDbPostgresStorageAdapter from "@eventualize/postgres-storage-adapter/EvDbPostgresStorageAdapter";
import { EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss/EvDbPgBossMessageSink";
import { FundsQueues } from "../FundsStream/FundsQueues.js";

const url = process.env.POSTGRES_CONNECTION!;

export const boss = new PgBoss(url);
await boss.start();
await FundsQueues.ensure(boss); // creates "funds" if missing

export const storage = new EvDbPostgresStorageAdapter(EvDbPostgresPrismaClientFactory.create(url), {
  messageSink: EvDbPgBossMessageSink.create(boss, [FundsQueues]),
  // EvDbPgBossMessageSink.create(boss, [FundsQueues], { alsoWriteOutbox: true }) to keep outbox rows
});
```

```ts
// commands/deposit.ts and commands/withdraw.ts  (unchanged pattern: get, append, store)
import FundsStreamFactory, { type FundsStreamType } from "../FundsStream/FundsStreamFactory.js";
import { storage } from "../infrastructure/storage.js";

export async function deposit(accountId: string, amount: number, currency: string) {
  const stream = (await FundsStreamFactory.get(accountId, storage, storage)) as FundsStreamType;
  stream.appendEventFundsDeposited({ amount, Currency: currency });
  await stream.store(); // one transaction: event row + "Deposit" job on "funds"
}

export async function withdraw(accountId: string, amount: number, currency: string) {
  const stream = (await FundsStreamFactory.get(accountId, storage, storage)) as FundsStreamType;
  if (stream.views.balance < amount) throw new Error("INSUFFICIENT_FUNDS");
  stream.appendEventFundsWithdrawal({ amount, Currency: currency });
  await stream.store(); // one transaction: event row + "Withdraw" job on "funds"
}
```

```ts
// workers/funds-worker.ts  (pg-boss API in plain view)
import type { EvDbPgBossJobData } from "@eventualize/postgres-pgboss/EvDbPgBossJobData";
import { boss } from "../infrastructure/storage.js";

type FundsJob =
  | EvDbPgBossJobData<"Deposit", { depositAmount: number; currency: string; balanceAfter: number }>
  | EvDbPgBossJobData<"Withdraw", { withdrawAmount: number; currency: string; balanceAfter: number }>;

await boss.work<FundsJob>("funds", { localConcurrency: 4 }, async ([job]) => {
  const msg = job.data; // msg.streamId is the account id
  switch (msg.messageType) {
    case "Deposit":
      await ledger.credit(msg.streamId, msg.payload.depositAmount, msg.payload.currency);
      break;
    case "Withdraw":
      await ledger.debit(msg.streamId, msg.payload.withdrawAmount, msg.payload.currency);
      break;
  }
});
```

## 11. Left to the builder

- The exact error message texts, and the `EvDbPgBossUnroutedChannelError` fields.
- How to make UUIDv7 ids (a small library or own code). They must be monotonic.
- Whether `ensure` also updates the options of an existing queue (`updateQueue`).
- The internal layout of the new package. It must follow the repo conventions:
  no barrel, `EvDb` prefix, tests next to the code.
