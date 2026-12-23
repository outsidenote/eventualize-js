# pg-boss Sample App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dedicated demo app where funds events become pg-boss jobs (written in the `store()` transaction), a worker calculates the balance into a separate `account-balance` stream, and a UI shows a live log and a shared time-travel timeline over both streams and the jobs.

**Architecture:** `apps/pgboss-sample-app/backend` (Express + the worker in one process, `EvDbPostgresStorageAdapter` with `EvDbPgBossMessageSink`) and `apps/pgboss-sample-app/frontend` (React + Vite, polls every 1 s). The log and timeline are built in the backend from the `events` table, the pg-boss `job` table and an app table `pgboss_sample.job_attempt`. Time-travel views come from `goToOffset` on each factory.

**Tech Stack:** TypeScript (ESM, NodeNext), pnpm workspace, `@eventualize/*` workspace packages, `pg-boss` 12.38, Express 4, React 18, Vite 6, `node:test`, Testcontainers Postgres.

**Spec:** [docs/superpowers/specs/2026-12-23-pgboss-sample-app-design.md](../specs/2026-12-23-pgboss-sample-app-design.md)

## Global Constraints

- Lives on branch `feat/pgboss-native-sink` (needs PR #56's packages).
- Packages: `pgboss-sample-backend`, `pgboss-sample-frontend`, both `"private": true`. No changeset.
- Add `"apps/pgboss-sample-app/*"` to `pnpm-workspace.yaml`.
- Stream types: `funds-stream` and `account-balance`. Stream id = account id.
- Queue `event.FundsChanged.CalculateBalance`: `{ policy: "key_strict_fifo", retryLimit: 3, orderBy: "stream" }`.
- Currency is always `"USD"`. Commands take `{ amount }` only.
- The balance shown anywhere comes only from the `account-balance` `Balance` view.
- Jobs are written only by the sink inside `store()`. No `boss.send` for funds jobs.
- Backend port 3100. Database `pgboss_sample`. App schema `pgboss_sample`. Vite proxies `/api` to `http://localhost:3100`.
- Settings: `workerDelayMs` 0–5000 (default 1500), `failNextJob` boolean (default false), in memory.
- Polling interval 1 s. No SSE.
- Repo conventions from `AGENTS.md`: `.js` import suffixes, `import type`, unused names start with `_`, stream factory modules hold only the builder + default export + optional `XStreamType`, pure view handlers, no `any`/`unknown` casts.
- Health check before and after each task: `pnpm build 2>&1 | grep "error TS" | wc -l` and `pnpm exec eslint . 2>&1 | grep -c " error "` must not go up.

## Review Focus

1. **Fast repeated deposits** (5 clicks in 1 s): balances must be applied in funds-offset order, one per funds event. Test: Task 5 integration "five quick deposits give five BalanceCalculated in sourceOffset order".
2. **Bad amounts** (`0`, `-5`, `"10"`, `NaN`, `1e13`, `10.005`): reject with 400, no event, no job. Test: Task 2 `parseAmount` cases.
3. **Withdraw more than the balance:** accepted; the calculated balance goes negative and is not clamped. Test: Task 3 "withdraw beyond balance gives negative amount".
4. **Backend restart during an attempt:** the attempt row has `ended_at = null`; the timeline must show it as `interrupted`, not `active` forever, once a later attempt exists or the job is done. Test: Task 4 `jobStateAt` case "open attempt followed by a later attempt is interrupted".
5. **Retry on a job that is not `failed`:** 409, nothing changes. Unknown account: log and timeline return empty lists, not 500. Test: Task 5 integration cases.

---

### Task 1: Backend package and domain (events, view, factories, queue)

**Files:**
- Modify: `pnpm-workspace.yaml` (add `apps/pgboss-sample-app/*`)
- Create: `apps/pgboss-sample-app/backend/package.json`, `tsconfig.json` (copy `apps/playground/backend` shape; deps add `@eventualize/postgres-pgboss`, `pg-boss` `^12.38.0`, `pg`; references add `../../../packages/adapters/postgres-pgboss`)
- Create: `apps/pgboss-sample-app/backend/src/domain/events.ts`
- Create: `apps/pgboss-sample-app/backend/src/domain/FundsQueues.ts`
- Create: `apps/pgboss-sample-app/backend/src/domain/fundsMessages.ts`
- Create: `apps/pgboss-sample-app/backend/src/domain/balanceView.ts`
- Create: `apps/pgboss-sample-app/backend/src/domain/PgBossFundsStreamFactory.ts`
- Create: `apps/pgboss-sample-app/backend/src/domain/AccountBalanceStreamFactory.ts`
- Test: `apps/pgboss-sample-app/backend/src/domain/balanceView.test.ts`, `src/domain/PgBossFundsStreamFactory.test.ts`

**Interfaces:**
- Produces:
  - `type FundsDeposited = { readonly amount: number; readonly currency: "USD" }`, `type FundsWithdrawn` same shape.
  - `type BalanceCalculated = { readonly amount: number; readonly delta: number; readonly currency: "USD"; readonly sourceOffset: number }`
  - `type FundsChangedPayload = { readonly accountId: string; readonly delta: number; readonly currency: "USD" }`
  - `const CALCULATE_BALANCE_QUEUE = "event.FundsChanged.CalculateBalance"`; `FundsQueues = EvDbPgBossQueues.define({...})`
  - `type FundsChangedJobData = EvDbPgBossJobData<"FundsChanged", FundsChangedPayload>`
  - `type BalanceState = { readonly amount: number; readonly currency: "USD"; readonly lastSourceOffset: number; readonly calculations: number }`; `balanceDefault = { amount: 0, currency: "USD", lastSourceOffset: -1, calculations: 0 }`; `balanceOnCalculated(state, e: BalanceCalculated): BalanceState`
  - `PgBossFundsStreamFactory` (stream type `funds-stream`, events `FundsDeposited`, `FundsWithdrawn`, no views, `withMessages` for both → one `FundsChanged` message on `CALCULATE_BALANCE_QUEUE`), `type PgBossFundsStreamType`
  - `AccountBalanceStreamFactory` (stream type `account-balance`, event `BalanceCalculated`, view `Balance`, no messages), `type AccountBalanceStreamType`

- [ ] **Step 1: Scaffold.** Add the workspace glob, the package files, run `pnpm install`. Expected: install succeeds, `pnpm build` count unchanged.
- [ ] **Step 2: Write the failing tests.**

```ts
// balanceView.test.ts
test("Given default state, When BalanceCalculated(amount 100, delta 100, sourceOffset 0), Then amount 100, lastSourceOffset 0, calculations 1", ...);
test("Given state, When handler runs, Then the input state object is unchanged", ...); // purity

// PgBossFundsStreamFactory.test.ts (in-memory adapter: packages/core/src/store/InMemoryStorageAdapter.test-support.ts)
test("Given a funds stream, When FundsWithdrawn(30) is appended, Then one message on CALCULATE_BALANCE_QUEUE with payload { accountId, delta: -30, currency: 'USD' }", ...);
test("Given a funds stream, When FundsDeposited(50) is appended, Then the message delta is 50 and messageType is 'FundsChanged'", ...);
```

- [ ] **Step 3: Run and confirm failure.** `node --import tsx --test 'apps/pgboss-sample-app/backend/src/domain/*.test.ts'` → FAIL (modules missing).
- [ ] **Step 4: Implement the domain files.** Messages via `FundsQueues.createFromMetadata(metadata, "FundsChanged", payload, CALCULATE_BALANCE_QUEUE)`; `accountId` from `metadata.streamCursor.streamId`.
- [ ] **Step 5: Run tests.** Same command → PASS. Run health check and `pnpm exec eslint apps/pgboss-sample-app`.
- [ ] **Step 6: Commit** `feat(pgboss-sample): backend package and domain`.

---

### Task 2: Commands and input parsing

**Files:**
- Create: `apps/pgboss-sample-app/backend/src/storage.ts` (`type SampleStorage = IEvDbStorageStreamAdapter & IEvDbStorageSnapshotAdapter`)
- Create: `apps/pgboss-sample-app/backend/src/errors.ts` (copy `ValidationError`, `NotFoundError`, add `ConflictError` from playground)
- Create: `apps/pgboss-sample-app/backend/src/commands/commands.ts`
- Create: `apps/pgboss-sample-app/backend/src/http/validation.ts`
- Test: `src/commands/commands.test.ts`, `src/http/validation.test.ts`

**Interfaces:**
- Consumes: Task 1 factories and event types.
- Produces:
  - `parseAmount(body: object): number` — throws `ValidationError` unless `amount` is a finite number, `> 0`, `<= 1e12`, at most 2 decimals.
  - `parseAccountId(raw: string): string` — `^[a-zA-Z0-9_-]{1,64}$`, else `ValidationError`.
  - `deposit(storage: SampleStorage, accountId: string, amount: number): Promise<{ offset: number }>`
  - `withdraw(storage: SampleStorage, accountId: string, amount: number): Promise<{ offset: number }>` — never checks the balance.

- [ ] **Step 1: Write the failing tests.**

```ts
for (const bad of [0, -5, "10", Number.NaN, 1e13, 10.005, undefined])
  test(`Given amount ${String(bad)}, When parseAmount, Then ValidationError`, ...);
test("Given amount 10.25, When parseAmount, Then 10.25", ...);
test("Given account 'a b', When parseAccountId, Then ValidationError", ...);
test("Given an empty account, When deposit(100) then withdraw(500), Then offsets 0 and 1 and both events stored", ...); // no balance check
```

- [ ] **Step 2: Run** `node --import tsx --test 'apps/pgboss-sample-app/backend/src/{commands,http}/*.test.ts'` → FAIL.
- [ ] **Step 3: Implement.** Load with `PgBossFundsStreamFactory.get(accountId, storage, storage)`, append, `store()`, return the stored event's offset. Check the first offset with the in-memory adapter and pin it in the test as observed (get-based streams may start at 0).
- [ ] **Step 4: Run tests** → PASS. Health check.
- [ ] **Step 5: Commit** `feat(pgboss-sample): deposit and withdraw commands`.

---

### Task 3: Worker logic and settings

**Files:**
- Create: `apps/pgboss-sample-app/backend/src/settings.ts`
- Create: `apps/pgboss-sample-app/backend/src/worker/AttemptRecorder.ts` (interface)
- Create: `apps/pgboss-sample-app/backend/src/worker/processBalanceJob.ts`
- Test: `src/worker/processBalanceJob.test.ts`

**Interfaces:**
- Consumes: Task 1 `FundsChangedJobData`, `AccountBalanceStreamFactory`; Task 2 `SampleStorage`.
- Produces:
  - `type Settings = { workerDelayMs: number; failNextJob: boolean }`; `class SettingsStore { get(): Settings; update(patch: Partial<Settings>): Settings; takeFailNext(): boolean }` — `update` throws `ValidationError` outside 0–5000; `takeFailNext` returns the flag and resets it.
  - `type AttemptOutcome = "succeeded" | "failed" | "skipped"`
  - `interface AttemptRecorder { start(a: { jobId: string; attempt: number; accountId: string; sourceOffset: number }): Promise<void>; end(jobId: string, attempt: number, outcome: AttemptOutcome, error?: string): Promise<void> }`
  - `type BalanceJob = { id: string; retryCount: number; data: FundsChangedJobData }`
  - `processBalanceJob(job: BalanceJob, deps: { storage: SampleStorage; settings: SettingsStore; attempts: AttemptRecorder; sleep: (ms: number) => Promise<void> }): Promise<AttemptOutcome>` — order: `attempts.start` (attempt = `retryCount + 1`), `sleep(workerDelayMs)`, fail-next check (throw `Error("forced failure (fail next job)")`), load balance stream, skip if `data.offset <= lastSourceOffset`, else append `BalanceCalculated { amount: prev + delta, delta, currency: "USD", sourceOffset: data.offset }` and `store()`, then `attempts.end`. On throw: `attempts.end(..., "failed", message)` then rethrow.

- [ ] **Step 1: Write the failing tests** (in-memory adapter, fake recorder that pushes to an array, `sleep` that resolves at once).

```ts
test("Given balance 0, When job delta 100 offset 0, Then BalanceCalculated amount 100 sourceOffset 0 and attempts [start#1, end#1 succeeded]", ...);
test("Given lastSourceOffset 3, When job offset 3, Then no event appended and outcome 'skipped'", ...);
test("Given failNextJob true, When job runs, Then it throws, attempt ends 'failed' with the message, and failNextJob is false after", ...);
test("Given retryCount 1, When job runs, Then attempt number is 2", ...);
test("Given balance 20, When job delta -50, Then amount -30 (withdraw beyond balance is not clamped)", ...);
test("Given workerDelayMs 1500, When job runs, Then sleep was called with 1500 before the stream is stored", ...);
test("Given SettingsStore, When update workerDelayMs 6000, Then ValidationError", ...);
```

- [ ] **Step 2: Run** `node --import tsx --test 'apps/pgboss-sample-app/backend/src/worker/*.test.ts'` → FAIL.
- [ ] **Step 3: Implement** `settings.ts`, `AttemptRecorder.ts`, `processBalanceJob.ts`.
- [ ] **Step 4: Run** → PASS. Health check.
- [ ] **Step 5: Commit** `feat(pgboss-sample): balance worker logic`.

---

### Task 4: Log and timeline building (pure)

**Files:**
- Create: `apps/pgboss-sample-app/backend/src/timeline/types.ts`
- Create: `apps/pgboss-sample-app/backend/src/timeline/buildTimeline.ts`
- Create: `apps/pgboss-sample-app/backend/src/timeline/jobStateAt.ts`
- Test: `src/timeline/buildTimeline.test.ts`, `src/timeline/jobStateAt.test.ts`

**Interfaces:**
- Produces:
  - Input rows: `EventRow = { streamType: "funds-stream" | "account-balance"; offset: number; eventType: string; storedAt: Date; payload: FundsDeposited | FundsWithdrawn | BalanceCalculated }`; `JobRow = { id: string; state: "created" | "retry" | "active" | "completed" | "cancelled" | "failed"; createdOn: Date; retryCount: number; sourceOffset: number }`; `AttemptRow = { jobId: string; attempt: number; startedAt: Date; endedAt: Date | null; outcome: AttemptOutcome | null; error: string | null }`.
  - `type TimelineKind = "funds" | "balance" | "jobCreated" | "attemptStarted" | "attemptEnded"`
  - `type TimelineItem = { key: string; at: string; kind: TimelineKind; label: string; fundsOffset: number | null; balanceOffset: number | null; jobId: string | null; attempt: number | null }`
  - `buildTimeline(events: EventRow[], jobs: JobRow[], attempts: AttemptRow[]): TimelineItem[]` — oldest first. Keys: `funds:<offset>`, `balance:<offset>`, `job:<id>:created`, `job:<id>:<attempt>:started`, `job:<id>:<attempt>:ended`. Tie order on equal time: funds, jobCreated, attemptStarted, balance, attemptEnded. `fundsOffset`/`balanceOffset` = last offset of that stream at or before the item (in sorted order), else `null`.
  - `type JobStateAt = "created" | "active" | "waitingRetry" | "completed" | "failed" | "interrupted"`
  - `jobStateAt(job: JobRow, attempts: AttemptRow[], at: Date): JobStateAt | null` — `null` before `createdOn`.
  - `buildLog(items: TimelineItem[], limit: number): TimelineItem[]` — newest first, at most `limit`.

- [ ] **Step 1: Write the failing tests** (fixed dates).

```ts
test("Given funds#0 and job created at the same time, When buildTimeline, Then funds item comes first", ...);
test("Given balance#0 stored before attempt#1 ended at the same ms, Then order is attemptStarted, balance, attemptEnded", ...);
test("Given funds#0, funds#1, balance#0, When buildTimeline, Then the item for funds#1 has fundsOffset 1 and balanceOffset null if before balance#0", ...);
test("Given any rows, Then no balance item has fundsOffset < its payload.sourceOffset", ...); // anti-goal 3
test("Given keys, When the same rows plus one new job are built again, Then earlier keys are unchanged", ...);
test("Given attempt#1 failed and attempt#2 succeeded, When jobStateAt between them, Then 'waitingRetry'", ...);
test("Given attempt#1 open (endedAt null) and attempt#2 started later, When jobStateAt after attempt#2 start, Then attempt#1 is reported 'interrupted' in its own ended item and the job is 'active'", ...);
test("Given job state 'failed' and 4 failed attempts, When jobStateAt after the last, Then 'failed'", ...);
test("Given at before createdOn, Then null", ...);
```

- [ ] **Step 2: Run** `node --import tsx --test 'apps/pgboss-sample-app/backend/src/timeline/*.test.ts'` → FAIL.
- [ ] **Step 3: Implement.** An open attempt (`endedAt` null) followed by a later attempt gets a synthetic `attemptEnded` item at the next attempt's `startedAt` with label `interrupted`.
- [ ] **Step 4: Run** → PASS. Health check.
- [ ] **Step 5: Commit** `feat(pgboss-sample): timeline and log builders`.

---

### Task 5: Postgres wiring, HTTP API and integration tests

**Files:**
- Create: `apps/pgboss-sample-app/backend/src/db/attemptTable.ts` (`ensureAttemptTable(pool)`, `PgAttemptRecorder implements AttemptRecorder`)
- Create: `apps/pgboss-sample-app/backend/src/db/readRows.ts` (`readEventRows`, `readJobRows`, `readAttemptRows`, `listAccounts`)
- Create: `apps/pgboss-sample-app/backend/src/timeline/stepDetail.ts`
- Create: `apps/pgboss-sample-app/backend/src/http/createApp.ts`, `src/http/errorHandler.ts` (copy from playground)
- Create: `apps/pgboss-sample-app/backend/src/startWorker.ts`, `src/server.ts`
- Create: `scripts/pgboss-sample/dev.sh`; Modify root `package.json` (`"pgboss-sample:dev": "bash scripts/pgboss-sample/dev.sh"`)
- Test: `src/tests/api.integration.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces:
  - `ensureAttemptTable(pool: pg.Pool): Promise<void>` — `CREATE SCHEMA IF NOT EXISTS pgboss_sample` + the table from the spec.
  - `readEventRows(pool, accountId): Promise<EventRow[]>`, `readJobRows(pool, accountId): Promise<JobRow[]>` (`pgboss.job` where `name = CALCULATE_BALANCE_QUEUE and data->>'streamId' = $1`; `sourceOffset` from `data->>'offset'`), `readAttemptRows(pool, accountId): Promise<AttemptRow[]>`, `listAccounts(pool): Promise<{ id: string; balance: number | null; stuck: boolean }[]>`.
  - `stepDetail(key, items, deps): Promise<StepDetail>` with `StepDetail = { item: TimelineItem; funds: { offset: number; eventType: string; payload: FundsDeposited | FundsWithdrawn; messages: { channel: string; messageType: string; payload: FundsChangedPayload }[] } | null; balance: { offset: number; event: BalanceCalculated; view: BalanceState } | null; jobs: { id: string; sourceOffset: number; state: JobStateAt }[]; lagEvents: number }`. Uses `goToOffset` on each factory. Unknown key → `NotFoundError`.
  - `startWorker(boss: PgBoss, deps): Promise<void>` — `FundsQueues.ensure(boss)` then `boss.work<FundsChangedJobData>(CALCULATE_BALANCE_QUEUE, async ([job]) => processBalanceJob(...))`.
  - `createApp(deps: { storage; pool; boss: Pick<PgBoss, "retry">; settings: SettingsStore }): express.Express` with routes:
    `GET /api/health`, `GET /api/accounts`, `POST /api/accounts/:id/deposit`, `POST /api/accounts/:id/withdraw`, `GET /api/accounts/:id/balance` (`{ balance: BalanceState | null, lagEvents }`), `GET /api/accounts/:id/log?limit=200` (limit 1–1000), `GET /api/accounts/:id/timeline` (`{ items }`), `GET /api/accounts/:id/timeline/:key`, `GET|PUT /api/settings`, `POST /api/jobs/:id/retry` (409 `ConflictError` unless the job state is `failed`).
  - `server.ts`: `pg.Pool` + `PgBoss` on `POSTGRES_CONNECTION`, `boss.start()`, `ensureAttemptTable`, `EvDbPostgresStorageAdapter(EvDbPostgresPrismaClientFactory.create(), { messageSink: EvDbPgBossMessageSink.create(boss, [FundsQueues]) })`, `startWorker`, listen on `PORT ?? 3100`, graceful `boss.stop()` on SIGINT/SIGTERM.

- [ ] **Step 1: Write the failing integration tests.** Container setup and migrations: copy `apps/playground/backend/src/tests/api.integration.test.ts` (`migrate()`); pg-boss start: see `apps/sample-app/src/tests/pgBossSink.integration.test.ts`. Use `workerDelayMs: 0`; poll helper `waitFor(fn, 10_000)`.

```ts
test("Given a deposit, Then the funds event and its job exist, and the job's data.offset equals the event offset", ...); // same tx
test("Given the job store would fail (sink with an unknown channel), Then no funds event is stored", ...); // rollback
test("Given deposit 100, When the worker runs, Then /balance returns amount 100 and lagEvents 0", ...);
test("Given five quick deposits of 1..5, Then five BalanceCalculated with sourceOffset ascending and final amount 15", ...);
test("Given failNextJob, When deposit, Then two attempt rows: #1 failed, #2 succeeded, and balance is correct", ...);
test("Given a worker that always throws (test-only recorder hook), Then the job ends 'failed', the account is stuck, the next deposit's job is not processed; When POST /api/jobs/:id/retry with a working worker, Then both are processed", ...);
test("Given a completed job, When POST /api/jobs/:id/retry, Then 409", ...);
test("Given an unknown account, When GET log and timeline, Then 200 with empty lists", ...);
test("Given amount -5, When POST deposit, Then 400 and no job", ...);
test("Given a timeline, When GET each key, Then balance view amount never reflects a funds event after the step's fundsOffset", ...);
```

- [ ] **Step 2: Run** `TEST_CONTAINER=true node --import tsx --test apps/pgboss-sample-app/backend/src/tests/api.integration.test.ts` → FAIL.
- [ ] **Step 3: Implement** the files above. Parse row types at the SQL boundary with typed mappers (no `as` casts on `unknown`).
- [ ] **Step 4: Run the integration tests** → PASS. Run all backend unit tests → PASS. Health check.
- [ ] **Step 5: Smoke run.** `pnpm pgboss-sample:dev` starts the backend; `curl -s localhost:3100/api/health` → `{"ok":true}`.
- [ ] **Step 6: Commit** `feat(pgboss-sample): API, worker wiring, integration tests`.

---

### Task 6: Frontend

**Files:**
- Create: `apps/pgboss-sample-app/frontend/` `package.json`, `tsconfig.json`, `vite.config.ts` (port 5174, proxy `/api` → `http://localhost:3100`), `index.html`, `src/main.tsx`, `src/App.tsx`, `src/styles.css`
- Create: `src/api/types.ts` (mirror the Task 5 response types), `src/api/client.ts`
- Create: `src/usePolling.ts`, `src/timelineCursor.ts`, `src/format.ts`
- Create: `src/panels/CommandPanel.tsx`, `src/panels/LogPanel.tsx`, `src/panels/TimeTravelPanel.tsx`, `src/panels/SettingsBar.tsx`
- Test: `src/timelineCursor.test.ts`, `src/format.test.ts`

**Interfaces:**
- Consumes: Task 5 HTTP API.
- Produces:
  - `nextCursor(keys: string[], current: string | null, move: "prev" | "next" | "newest" | { index: number }): string | null` — keeps `current` when it is still in `keys`; `newest` is the last key.
  - `formatAmount(n: number): string` (`"-30.00 USD"`), `isNegative(n): boolean` for red styling.
  - `usePolling<T>(fetcher: () => Promise<T>, ms = 1000): { data: T | null; error: string | null }`.

- [ ] **Step 1: Write the failing tests.**

```ts
test("Given keys [a,b,c] and current b, When new key d arrives, Then current stays b", ...);
test("Given current c, When next, Then c (end)", ...);
test("Given current removed from keys, When nextCursor, Then newest", ...);
test("Given -30, When formatAmount, Then '-30.00 USD' and isNegative true", ...);
```

- [ ] **Step 2: Run** `node --import tsx --test 'apps/pgboss-sample-app/frontend/src/*.test.ts'` → FAIL.
- [ ] **Step 3: Implement** helpers, then panels per the spec's UI sketch: account picker + new account; amount + Deposit/Withdraw; calculated balance with lag and red when negative; settings bar (delay, fail next job); log (newest first, hover highlights linked items, stuck badge + Retry on failed job); time travel (◀ ▶, slider, newest, three columns funds / jobs / balance).
- [ ] **Step 4: Run** tests → PASS; `pnpm --filter pgboss-sample-frontend run typecheck` → clean. Wire `dev.sh` to run both packages (`pnpm --parallel --filter pgboss-sample-backend --filter pgboss-sample-frontend run dev`).
- [ ] **Step 5: Manual check** with `pnpm pgboss-sample:dev`: deposit 100 → log shows funds, job created, attempt started, balance, attempt ended; balance shows 100 after ~1.5 s; stepping the timeline shows lag 1 then 0. Record what you saw in the task report.
- [ ] **Step 6: Commit** `feat(pgboss-sample): frontend`.

---

### Task 7: Docs

**Files:**
- Create: `apps/pgboss-sample-app/README.md` (run, what to check, API table, the `job_attempt` table and that its writes are outside the balance `store()` transaction, why a `failed` job blocks the account on `key_strict_fifo`)
- Modify: `docs/guides/outbox.md` (Native pg-boss sink section: link to the app), `docs/README.md`, `llms.txt`, `AGENTS.md` (layout table row for `apps/pgboss-sample-app`)

- [ ] **Step 1: Write the docs.** API table must match `createApp` routes exactly.
- [ ] **Step 2: Verify** links resolve: `grep -n "pgboss-sample-app" docs/README.md llms.txt AGENTS.md docs/guides/outbox.md` → one hit each.
- [ ] **Step 3: Final gate.** `pnpm build`, `pnpm lint`, `pnpm test:unit`, `pnpm test:postgres`, the app's integration test. All pass; counts not up.
- [ ] **Step 4: Commit** `docs(pgboss-sample): README and links`.
