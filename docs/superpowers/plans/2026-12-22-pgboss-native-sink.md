# Native pg-boss Sink Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With the Postgres provider, `store()` writes pg-boss jobs in the same transaction as the events, with no outbox row, trigger or relay.

**Architecture:** `relational-storage-adapter` gets a generic, protected message-sink extension point. When a sink is present, it runs an interactive Prisma transaction. `postgres-storage-adapter` gets `EvDbPostgresStorageAdapter`, which exposes the sink option. The new package `@eventualize/postgres-pgboss` holds all pg-boss code: a typed queue map (`EvDbPgBossQueues`), the sink, the job-data type and the errors. `types` and `core` do not change.

**Tech Stack:** TypeScript (ESM, NodeNext), Prisma 7.10.1 with `@prisma/adapter-pg`, pg-boss `^12.38.0`, `node:test`, Testcontainers.

**Spec:** [docs/superpowers/specs/2026-12-22-pgboss-native-sink-design.md](../specs/2026-12-22-pgboss-native-sink-design.md). Read sections 3 (decisions D1–D10), 5 (API) and 6 (behavior) before any task.

## Global Constraints

- No change to `packages/types` or `packages/core` (anti-goal).
- With no sink, the write path stays `this.prisma.$transaction([storeEventsQuery, storeMessagesQuery])`, the same code.
- No raw SQL against `pgboss.*` tables. Use only the public pg-boss API (`insert`, `getQueue`, `createQueue`).
- `pg-boss` is a dependency of `@eventualize/postgres-pgboss` only: `"pg-boss": "^12.38.0"`.
- Internal deps use `workspace:^`. ESM: relative imports end in `.js`. Use `import type` for type-only imports. No barrel `index.ts`. File names: classes use PascalCase with the `EvDb` prefix, helper functions use camelCase.
- Tests sit next to the code (`Name.test.ts`) and use `node:test` with Given/When/Then names. Integration tests go in `apps/sample-app/src/tests/*.integration.test.ts`.
- No `any`. No `unknown` or casts, except at the one Prisma-to-pg-boss seam (Task 3), and only with a comment.
- Health check before and after each task: `pnpm build 2>&1 | grep "error TS" | wc -l` and `pnpm exec eslint . 2>&1 | grep -c " error "`. Neither count may go up.

## Review Focus

1. **Two messages of one stream on a `key_strict_fifo` queue in one `store()`.** They must be handled in append order. Pinned by the order integration test (Task 4) and the monotonic-id unit test (Task 2).
2. **A channel listed in both the queue map and `outboxChannels`.** It must give one job and one outbox row, not two jobs. Pinned in Task 3.
3. **Optimistic-concurrency conflict with a sink.** `store()` must still throw `OPTIMISTIC_CONCURRENCY_VIOLATION`, not a raw Prisma error, and no job may remain. Pinned in Task 1.
4. **A `store()` whose events produce no messages.** The sink must not call `boss.insert` with an empty array. Pinned in Task 3.
5. **The same queue name in two queue maps.** `EvDbPgBossMessageSink.create` must throw at startup, not at the first `store()`. Pinned in Task 3.

---

### Task 1: Sink extension point and `EvDbPostgresStorageAdapter`

**Files:**
- Create: `packages/adapters/relational-storage-adapter/src/EvDbPrismaMessageSink.ts`
- Modify: `packages/adapters/relational-storage-adapter/src/EvDbPrismaStorageAdapter.ts` (`_storeStreamAsync`, about lines 146–205)
- Create: `packages/adapters/postgres-storage-adapter/src/EvDbPostgresStorageAdapter.ts`
- Test: `apps/sample-app/src/tests/messageSink.integration.test.ts`

**Interfaces:**
- Produces:
  - `export type EvDbPrismaTransaction = Prisma.TransactionClient` (from `./generated/prisma/client.js`)
  - `export interface EvDbPrismaMessageSink { write(tx: EvDbPrismaTransaction, messages: ReadonlyArray<EvDbMessage>): Promise<ReadonlyArray<EvDbMessage>> }`. It returns the messages the adapter must also write to `outbox`.
  - In `EvDbPrismaStorageAdapter`: `protected getMessageSink(): EvDbPrismaMessageSink | undefined` (base returns `undefined`).
  - `export interface EvDbPostgresStorageAdapterOptions { messageSink?: EvDbPrismaMessageSink }`
  - `export default class EvDbPostgresStorageAdapter extends EvDbPrismaStorageAdapter`, with `constructor(prisma: PrismaClient, options?: EvDbPostgresStorageAdapterOptions)`. It calls `super(prisma, { kind: "postgres" })`. It also has a named export.

- [ ] **Step 1: Write the failing integration test** (Postgres only; skip when `testManager.supportedDatabases` lacks `EVENT_STORE_TYPE.POSTGRES`). Use a test sink that records the messages it gets and returns a set chosen by the test. The test names and assertions:
  - `Given a sink, When store() with 2 events producing 2 messages, Then sink.write gets both messages in append order and events table has 2 rows`
  - `Given a sink returning 1 message, When store(), Then outbox has exactly that 1 row`
  - `Given a sink returning [], When store(), Then outbox has 0 rows`
  - `Given a sink that throws, When store(), Then it rejects with that error and events and outbox have 0 rows`
  - `Given a sink and a stream already stored at offset 1, When a second stream instance stores offset 1, Then it rejects with message "OPTIMISTIC_CONCURRENCY_VIOLATION"`
  - `Given no sink (EvDbPostgresStorageAdapter without options), When store(), Then outbox rows equal the produced messages` (today's behavior)
  Use the existing `PointsStream` factory and `Steps.clearEnvironment` in `beforeEach`. Count rows with `storeClient.events.count()` and `storeClient.outbox.count()`.

- [ ] **Step 2: Run it and confirm it fails**
  Run: `pnpm build && TEST_CONTAINER=true TEST_DATABASES=Postgres pnpm exec dotenv -e .env.test -- node --import tsx --test apps/sample-app/src/tests/messageSink.integration.test.ts`
  Expected: FAIL, because `EvDbPostgresStorageAdapter` cannot be resolved.

- [ ] **Step 3: Implement the extension point**
  In `_storeStreamAsync`: if `this.getMessageSink()` is `undefined`, keep the current code unchanged. Otherwise, run `this.prisma.$transaction(async (tx) => { … })`:
  1. `tx.events.createMany({ data: eventsToInsert })`
  2. `const toOutbox = await sink.write(tx, messages)`
  3. If `toOutbox.length > 0`, run `tx.outbox.createMany({ data: <rows mapped from toOutbox> })`.

  Extract the existing message-to-row mapping into a private function, so both paths share it. Keep the `isOccException` wrap around both paths. `StreamStoreAffected` counts all `messages` by type, as today.

- [ ] **Step 4: Implement `EvDbPostgresStorageAdapter`.** Keep the sink in a private field and override `getMessageSink()`. Add `@eventualize/relational-storage-adapter` types as needed. No new dependency.

- [ ] **Step 5: Run the test.** Expected: PASS. Then run `pnpm test:postgres`. Expected: every existing test passes.

- [ ] **Step 6: Health check, then commit**
  ```bash
  git add packages/adapters/relational-storage-adapter/src packages/adapters/postgres-storage-adapter/src apps/sample-app/src/tests/messageSink.integration.test.ts
  git commit -m "feat(postgres): message sink extension point and EvDbPostgresStorageAdapter"
  ```

---

### Task 2: New package and the typed queue map

**Files:**
- Create: `packages/adapters/postgres-pgboss/package.json`, `tsconfig.json`, `tsconfig.test.json`, `README.md` (stub, filled in Task 6)
- Create: `packages/adapters/postgres-pgboss/src/EvDbPgBossQueues.ts`
- Create: `packages/adapters/postgres-pgboss/src/createMonotonicUuidV7.ts`
- Test: `src/EvDbPgBossQueues.test.ts`, `src/createMonotonicUuidV7.test.ts`, `src/EvDbPgBossQueues.types.test-support.ts`
- Modify: root `tsconfig.json` (`paths` + `references`), root `package.json` script `typecheck:tests` (append `&& tsc -p packages/adapters/postgres-pgboss/tsconfig.test.json --noEmit --composite false --incremental false`)

**Interfaces:**
- Produces:
  - `export type EvDbPgBossQueueConfig` = `Omit<Queue, "name" | "policy">` (pg-boss `Queue` type) intersected with one of:
    - `{ policy: "key_strict_fifo"; orderBy?: "stream" }`
    - `{ policy?: "standard"; orderBy?: "stream" | "none" }`
    - `{ policy: "short" | "singleton" | "stately" | "exclusive"; orderBy?: "none" }`

    The default `orderBy` is `"stream"` for `key_strict_fifo` and `standard`, and `"none"` otherwise.
  - `export class EvDbPgBossQueues<TName extends string>` with:
    - `static define<const TMap extends Record<string, EvDbPgBossQueueConfig>>(map: TMap): EvDbPgBossQueues<Extract<keyof TMap, string>>`
    - `readonly names: ReadonlyArray<TName>`
    - `createFromMetadata(metadata: IEvDbEventMetadata, messageType: string, payload: IEvDbPayloadData, queue: TName): EvDbMessage`. It delegates to `EvDbMessage.createFromMetadata(metadata, messageType, payload, queue)`.
    - `orderByOf(queue: TName): "stream" | "none"`
    - `ensure(boss: PgBoss): Promise<void>`. For each name, if `await boss.getQueue(name)` is `null`, it calls `boss.createQueue(name, <config without orderBy>)`. It does not update existing queues.
  - `export function createMonotonicUuidV7(): string`. This is RFC 9562 UUIDv7. Within one process, each result is strictly greater than the previous one, also within the same millisecond: increment a 12-bit counter in `rand_a`, and borrow from the timestamp when it overflows.

- [ ] **Step 1: Scaffold the package.** Copy the shape of `packages/adapters/postgres-storage-adapter/package.json`: name `@eventualize/postgres-pgboss`, version `0.0.0`, the same `exports` wildcard, and `"test": "echo tests run from the repo root"`. Dependencies: `@eventualize/types`, `@eventualize/relational-storage-adapter`, `@eventualize/postgres-storage-adapter` (all `workspace:^`), and `pg-boss` `^12.38.0`. Copy the `tsconfig.json` from core, with `exclude` for `*.test.ts` and `*.test-support.ts`, and `references` to `types`, `relational-storage-adapter` and `postgres-storage-adapter`. Copy `tsconfig.test.json` from `packages/core/tsconfig.test.json`. Run `pnpm install`.

- [ ] **Step 2: Write the failing tests**
  - `createMonotonicUuidV7`: `Given 10_000 calls in a tight loop, Then every id matches /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/ and ids are strictly increasing as strings`.
  - `EvDbPgBossQueues`:
    - `Given define({ funds: {policy:"key_strict_fifo"} }), Then names deep-equals ["funds"] and orderByOf("funds") is "stream"`
    - `Given define({ s: {policy:"singleton"} }), Then orderByOf("s") is "none"`
    - `When createFromMetadata(metadata, "Withdraw", {a:1}, "funds"), Then message.channel is "funds", messageType "Withdraw", payload {a:1}, streamCursor equals metadata.streamCursor`
    - `Given a fake boss where getQueue returns null for "funds" and a row for "risk", When ensure(boss), Then createQueue was called once with ("funds", {policy:"key_strict_fifo", retryLimit:3}) and no orderBy key`
  - `EvDbPgBossQueues.types.test-support.ts` (`@ts-expect-error` lines):
    - `createFromMetadata(m, "X", {}, "fundz")`
    - `define({ q: { policy: "singleton", orderBy: "stream" } })`
    - `define({ q: { policy: "key_strict_fifo", orderBy: "none" } })`

  For the fake boss, use a small object typed as `Pick<PgBoss, "getQueue" | "createQueue">`. `ensure` must accept that `Pick` type, so tests need no cast.

- [ ] **Step 3: Run and confirm the failures.** Run: `node --import tsx --test packages/adapters/postgres-pgboss/src/*.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 4: Implement both files.**

- [ ] **Step 5: Run the tests, plus `pnpm build` and `pnpm typecheck:tests`.** Expected: all pass. The `@ts-expect-error` lines are "used" (no unused-directive error).

- [ ] **Step 6: Health check, then commit:** `feat(postgres-pgboss): package scaffold and typed queue map`.

---

### Task 3: `EvDbPgBossMessageSink`, errors and job data

**Files:**
- Create: `packages/adapters/postgres-pgboss/src/EvDbPgBossMessageSink.ts`
- Create: `packages/adapters/postgres-pgboss/src/EvDbPgBossJobData.ts`
- Create: `packages/adapters/postgres-pgboss/src/EvDbPgBossUnroutedChannelError.ts`
- Create: `packages/adapters/postgres-pgboss/src/EvDbPgBossJobNotInsertedError.ts`
- Test: `src/EvDbPgBossMessageSink.test.ts`

**Interfaces:**
- Consumes: `EvDbPrismaMessageSink`, `EvDbPrismaTransaction` (Task 1); `EvDbPgBossQueues`, `createMonotonicUuidV7` (Task 2).
- Produces:
  - `export type EvDbPgBossJobData<TType extends string = string, TPayload = IEvDbPayloadData> = { messageId: string; streamType: string; streamId: string; offset: number; eventType: string; channel: string; messageType: TType; traceparent?: string; tracestate?: string; capturedAt: string; capturedBy: string; payload: TPayload }`
  - `export class EvDbPgBossUnroutedChannelError extends Error`, with `readonly channel: string` and `readonly messageType: string`. Message: `No pg-boss queue or outbox channel for channel "<channel>" (message type "<messageType>")`.
  - `export class EvDbPgBossJobNotInsertedError extends Error`, with `readonly queue: string`, `readonly expected: number` and `readonly inserted: number`.
  - `export interface EvDbPgBossMessageSinkOptions { outboxChannels?: ReadonlyArray<string>; alsoWriteOutbox?: boolean }`
  - `export class EvDbPgBossMessageSink implements EvDbPrismaMessageSink`, with:
    - `static create(boss: Pick<PgBoss, "insert">, queues: ReadonlyArray<EvDbPgBossQueues<string>>, options?: EvDbPgBossMessageSinkOptions): EvDbPgBossMessageSink`
    - `write(tx, messages)`

- [ ] **Step 1: Write the failing unit tests.** Use a fake boss that records `insert(name, jobs, options)` calls and returns `jobs.map(j => j.id)` (or a shorter array when a test asks for it). Use a fake `tx` whose `$queryRawUnsafe` is never called, because the fake boss does not call `db`. Tests:
  - `Given queues {funds: key_strict_fifo}, When write 3 messages on "funds" from stream ("funds-stream","acc-1"), Then one insert("funds", jobs, {db, returnId:true}) with 3 jobs, each singletonKey "funds-stream:acc-1", ids strictly increasing, data deep-equals the EvDbPgBossJobData of each message (capturedAt as ISO string)`
  - `Given queue with orderBy "none", Then jobs have no singletonKey`
  - `Given messages on "funds" and "risk" queues interleaved, Then one insert per queue, each keeping append order`
  - `Given a message on channel "audit" in neither list, When write, Then rejects with EvDbPgBossUnroutedChannelError {channel:"audit"} and insert was never called`
  - `Given outboxChannels ["risk"] and a message on "risk" only, Then no insert and write returns [that message]`
  - `Given "funds" in queues and outboxChannels, Then one job and write returns [that message]`
  - `Given alsoWriteOutbox true, Then write returns all messages`
  - `Given insert returns 2 ids for 3 jobs, Then rejects with EvDbPgBossJobNotInsertedError {queue:"funds", expected:3, inserted:2}`
  - `Given insert returns null, Then rejects with EvDbPgBossJobNotInsertedError {inserted:0}`
  - `Given no messages, When write([]), Then insert is never called and returns []`
  - `Given two queue maps both defining "funds", When create, Then throws Error with message containing "funds"`

- [ ] **Step 2: Run and confirm the failures.**

- [ ] **Step 3: Implement.** `write`:
  1. Validate every channel, before any insert.
  2. Group by queue, keeping order.
  3. Build `JobInsert<EvDbPgBossJobData>` with `id: createMonotonicUuidV7()`. Add `singletonKey: \`${streamType}:${streamId}\`` when `orderByOf(queue) === "stream"`.
  4. Call `boss.insert(queue, jobs, { db: toPgBossDb(tx), returnId: true })`.
  5. Compare `(result ?? []).length` with `jobs.length`.
  6. Return the outbox messages.

  `toPgBossDb(tx)` is a module-private function. It returns pg-boss's `Db`: `executeSql: async (text, values = []) => ({ rows: await tx.$queryRawUnsafe<Array<{ id: string }>>(text, ...values) })`. This is the single typed seam.

- [ ] **Step 4: Run the tests, `pnpm build` and `pnpm typecheck:tests`.** Expected: pass.

- [ ] **Step 5: Health check, then commit:** `feat(postgres-pgboss): message sink, job data and errors`.

---

### Task 4: Postgres + pg-boss integration tests

**Files:**
- Test: `apps/sample-app/src/tests/pgBossSink.integration.test.ts`
- Modify: `apps/sample-app/package.json` (add `@eventualize/postgres-pgboss: workspace:^` and `pg-boss: ^12.38.0`), `apps/sample-app/tsconfig.json` (reference the new package)

**Interfaces:**
- Consumes: everything from Tasks 1–3. Wire it as in spec section 5.3, with `new PgBoss(connection)` and `await boss.start()` in `before`, and `boss.stop()` in `after`.

- [ ] **Step 1: Write the tests** (Postgres only). In `beforeEach`, run `Steps.clearEnvironment` and `boss.deleteAllJobs(<queue>)` for each test queue. If that method name differs in 12.38, use the one `index.d.ts` declares for deleting a queue's jobs. Use a test stream factory in a `.test-support.ts` file, with messages created by `TestQueues.createFromMetadata`.
  - `Given queue "it-funds" (key_strict_fifo), When store() of 2 events, Then boss.findJobs("it-funds") has 2 jobs with data.messageType per event and outbox count 0`
  - `Given a message on channel "it-missing" whose queue map entry exists but the queue was never created, When store(), Then rejects with an error whose message contains "does not exist" and events count 0`
  - `Given an unrouted channel, When store(), Then rejects with EvDbPgBossUnroutedChannelError and events count 0 and no jobs`
  - `Given outboxChannels ["it-funds"], When store(), Then 1 job and 1 outbox row per message`
  - `Given 3 streams × 10 messages, one store() each, a worker with localConcurrency 4 and random 0–20 ms delays, and the 5th job of stream 2 failing once (retryLimit 1, retryDelay 0), Then each stream's handled messageIds equal its append order`. Wait for completion by polling `findJobs` until all reach `completed`, with a 30 s cap.

- [ ] **Step 2: Run:** `pnpm build && TEST_CONTAINER=true TEST_DATABASES=Postgres pnpm exec dotenv -e .env.test -- node --import tsx --test apps/sample-app/src/tests/pgBossSink.integration.test.ts`. Expected: PASS. If any assertion fails, debug the implementation (superpowers:systematic-debugging). Do not weaken the test.

- [ ] **Step 3: Run `pnpm test:postgres`.** Expected: all pass.

- [ ] **Step 4: Health check, then commit:** `test(postgres-pgboss): Postgres integration tests`.

---

### Task 5: Move `apps/e2e/funds` to the sink

**Files:**
- Modify: `apps/e2e/funds/src/server.ts` (remove `installOutboxTrigger`; use `EvDbPostgresStorageAdapter` with the sink)
- Create: `apps/e2e/funds/src/BusinessCapabilities/Funds/slices/AccountLeaderboard/pgboss/LeaderboardQueues.ts`
- Modify: `.../AccountLeaderboard/pgboss/index.ts` (the job type becomes `EvDbPgBossJobData<"FundsChanged", Payload>`; drop its own `createQueue`)
- Modify: `.../swimlanes/Funds/messages/fundsChangedMessages.ts` (use `LeaderboardQueues.createFromMetadata(..., LEADERBOARD_QUEUE)`)
- Modify: `apps/e2e/funds/package.json` and `tsconfig.json` (add `@eventualize/postgres-pgboss`)

**Interfaces:**
- Consumes: `EvDbPgBossQueues.define({ [LEADERBOARD_QUEUE]: { policy: "standard" } })`, `EvDbPgBossMessageSink.create(boss, [LeaderboardQueues], { outboxChannels: [LEADERBOARD_QUEUE] })`. The channel is in both lists, because Debezium still needs the outbox row for Kafka. It routes by `message_type`, so a channel change does not affect it.

- [ ] **Step 1:** Make the changes. At startup, after `boss.start()`, run `await LeaderboardQueues.ensure(boss)`. Then run `DROP TRIGGER IF EXISTS leaderboard_pgboss_trigger ON outbox` once through the existing `pool`, so dev databases from the old setup do not create duplicate jobs. Keep this one statement and comment why.
- [ ] **Step 2:** Run `pnpm build` and `pnpm --filter ./apps/e2e/funds test:unit`. Expected: pass.
- [ ] **Step 3: Manual check** (needs Docker). Start the app stack as in `apps/e2e/funds/README.md`. Make one deposit. Expected: the leaderboard worker logs the account, the RiskAssessment Kafka consumer still gets `FundsChanged`, and `SELECT count(*) FROM outbox` grows by 1. Report what you saw. If Docker is not available, say so and skip.
- [ ] **Step 4: Health check, then commit:** `refactor(e2e-funds): deliver FundsChanged via the pg-boss sink`.

---

### Task 6: Docs, ADR, changesets

**Files:**
- Modify: `docs/guides/outbox.md` (new section "Native pg-boss sink (Postgres)" before Option A, using spec section 10's sample; tell workers not to turn off `orderByCreatedOn` and to keep `orderBy: "stream"` for per-stream order; keep the trigger section as the option for setups without the sink)
- Create: `docs/adr/0006-native-pgboss-sink.md` (context, decisions D1–D10, consequences)
- Fill: `packages/adapters/postgres-pgboss/README.md` (install, queue map, sink options, errors, job data, the 12.38 version note)
- Modify: `packages/adapters/postgres-storage-adapter/README.md` (`EvDbPostgresStorageAdapter`, `messageSink`), `docs/guides/storage-adapters.md` (extension point), `docs/README.md`, `llms.txt`, `AGENTS.md` layout table (a new row for `packages/adapters/postgres-pgboss`)
- Create: changesets via `pnpm changeset`: minor for `@eventualize/relational-storage-adapter` and `@eventualize/postgres-storage-adapter`, minor (first release) for `@eventualize/postgres-pgboss`

- [ ] **Step 1:** Write the docs. Every code sample must match the exported names from Tasks 1–3.
- [ ] **Step 2:** Run `pnpm lint`. Expected: clean (prettier covers only `.ts`).
- [ ] **Step 3:** Commit: `docs: native pg-boss sink guide, ADR 0006, changesets`.

---

### Final gate (before merge)

- [ ] `pnpm build`, `pnpm lint`, `pnpm typecheck:tests`, and `pnpm test` (all databases). Paste the summary lines.
- [ ] Both health-check counts are no higher than at the start.
- [ ] Run `git diff main --stat -- packages/types packages/core`. Expected: empty.
