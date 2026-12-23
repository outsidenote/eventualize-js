# pg-boss sample app: design

Date: 2026-12-23
Status: approved
Feature it shows: the native pg-boss sink (`@eventualize/postgres-pgboss`, PR #56)

## Why

The pg-boss sink writes jobs in the same transaction as the events. That is hard to see
in tests or in `apps/e2e/funds`, where pg-boss is one transport among Kafka, CDC and OTel.
This app is a dedicated, hands-on demo. A user deposits and withdraws, then watches each
event become a job, the job get picked up and finish, and a derived event appear on a
second stream. A shared time-travel timeline shows this step by step, including the lag
between a funds event and its calculated balance.

## Goals

- Deposit and withdraw on an account from a UI.
- The balance is **not** a view on the funds stream. A pg-boss worker calculates it from
  the funds events and stores a `BalanceCalculated` event on a separate stream. A view on
  that stream holds the balance the UI shows.
- A live log monitor with: events of both streams and the pg-boss jobs with their state.
- One shared time-travel timeline over both streams and the jobs, stepped one item at a
  time.

## Non-goals

- Kubernetes deploy. Local dev only (docker-compose Postgres), like `pnpm playground:dev`.
- Kafka, CDC, Debezium, outbox table, OTel exporters.
- Auth, multi-user, production hardening.
- Generators, detectors and the large-history paging of `apps/playground`.
- A shared UI package with `apps/playground`. Patterns are copied, not imported.

## Anti-goals (a failure even if it runs)

- The balance shown comes from anywhere other than the `BalanceCalculated` view.
- The job is written outside the `store()` transaction (for example a manual `boss.send`
  after `store()`). That would hide the feature the app exists to show.
- The time-travel step shows a state that never existed (for example a balance event
  before the funds event that caused it).

## Constraints

- Lives in this monorepo, pnpm, ESM `NodeNext`, `.js` import suffixes, `import type`,
  stream factory module shape enforced by `enforce-stream-factory-module`.
- Uses `@eventualize/postgres-pgboss` and `EvDbPostgresStorageAdapter` as published by
  PR #56. `pg-boss` `^12.38.0` (peer dependency of the sink).
- Workspace packages resolve from `dist/`; `pnpm build` before running.
- `pnpm-workspace.yaml` covers `apps/*` but not nested app folders; add
  `apps/pgboss-sample-app/*`.

## Approaches considered

| Approach | Trade-off | Decision |
|---|---|---|
| 1. New app `apps/pgboss-sample-app` (backend + frontend) in the playground's shape | Some duplicated UI code (split layout, API client) | **Picked by the owner.** Dedicated, clear story. |
| 2. A pg-boss mode inside `apps/playground` | Reuses UI, but mixes two demos | Dropped: owner wants a dedicated app. |
| 3. Add a UI to `apps/e2e/funds` | Kafka/CDC/OTel noise hides pg-boss | Dropped. |

Where `BalanceCalculated` lives was also decided: first "same stream", then changed by
the owner to **a separate stream**. Time travel: **one shared timeline** (picked over two
independent cursors).

## Decided design

### Layout

```
apps/pgboss-sample-app/
  README.md
  backend/    Express API, stream factories, pg-boss worker   (package pgboss-sample-backend)
  frontend/   React + Vite UI                                 (package pgboss-sample-frontend)
scripts/pgboss-sample/dev.sh      root script: pnpm pgboss-sample:dev
```

`dev.sh` follows `scripts/playground/dev.sh`: `pnpm build`, root docker-compose Postgres,
creates database `pgboss_sample`, `prisma migrate deploy`, runs backend (:3100) and Vite.

### Streams (per account, stream id = account id)

**`funds-stream`** (`PgBossFundsStreamFactory`)
- Events: `FundsDeposited { amount, currency }`, `FundsWithdrawn { amount, currency }`.
- No views.
- Messages: each event emits one `FundsChanged` message to queue
  `event.FundsChanged.CalculateBalance` via `FundsQueues.createFromMetadata(...)`.
  Payload: `{ accountId, delta, currency }` (`delta` negative on withdraw).

**`account-balance`** (`AccountBalanceStreamFactory`)
- Event: `BalanceCalculated { amount, delta, currency, sourceOffset }`.
- View `Balance`: `{ amount, currency, lastSourceOffset, calculations }`. Pure handler.
- No messages. So the worker never produces jobs.

### Queue

```ts
export const FundsQueues = EvDbPgBossQueues.define({
  "event.FundsChanged.CalculateBalance": { policy: "key_strict_fifo", retryLimit: 3, orderBy: "stream" },
});
```

`orderBy: "stream"` sets `singletonKey = funds-stream:<accountId>`, so jobs of one account
run one at a time, in order. Different accounts run in parallel.

### Flow

1. `POST /api/accounts/:id/deposit` (or `withdraw`) appends to `funds-stream/:id` and
   calls `store()`. The sink writes the job in the same transaction.
2. The worker (`boss.work`) takes the job. It loads `account-balance/:id`, reads the
   `Balance` view, and:
   - skips when `job.data.offset <= lastSourceOffset` (duplicate delivery is a no-op);
   - otherwise appends `BalanceCalculated { amount: prev + delta, delta, currency,
     sourceOffset: job.data.offset }` and calls `store()`.
   An error (including an offset conflict) throws, so pg-boss retries.
3. The UI reads the balance from the `Balance` view.

Withdraw beyond the balance: the command handler cannot know the calculated balance for
sure (it lags). The command is accepted; the calculated balance may go negative and the UI
shows it in red. (Builder may not add a funds-stream view to block it: anti-goal.)

### Demo controls (to make the steps visible)

- **Worker delay** (0-5000 ms, default 1500): the worker sleeps before it calculates, so
  `created`, `active` and `completed` are far enough apart to see.
- **Fail next job** (checkbox, one-shot): the next job throws once, so the log shows a
  retry.

Both are runtime settings on the backend (`PUT /api/settings`), held in memory.

### Log monitor

One list per account, newest first, polled every 1 s. Item kinds:

| Kind | Source | Time used |
|---|---|---|
| funds event | `events` table, `stream_type = 'funds-stream'` | `stored_at` |
| balance event | `events` table, `stream_type = 'account-balance'` | `stored_at` |
| job created | pg-boss `job` table, `data->>'streamId' = :id` | `created_on` |
| job attempt started / succeeded / failed (with error) / skipped (duplicate) | app table `job_attempt` | `started_at`, `ended_at` |
| job state now (`completed`, `retry`, `failed`) | pg-boss `job` table | shown on the job, not a log item |

Job items link to their funds event (`data.offset`), and balance events link to their job
through `sourceOffset`. Hovering one highlights the others.

#### `job_attempt` table (owner decision: exact attempt history)

pg-boss keeps one row per job and overwrites `started_on` on each retry, so it cannot
show attempts in order. The worker records each attempt itself:

```
job_attempt(
  job_id uuid, attempt int, account_id text, source_offset bigint,
  started_at timestamptz, ended_at timestamptz null,
  outcome text null,  -- 'succeeded' | 'failed' | 'skipped'
  error text null,
  primary key (job_id, attempt)
)
```

- The worker inserts the row (`attempt = job.retryCount + 1`, `started_at = now()`)
  before the delay, and updates `ended_at`, `outcome`, `error` when it finishes or throws.
- A crashed process leaves `ended_at` null; the UI shows it as "interrupted".
- The table lives in the app database, schema `pgboss_sample`, created at backend
  startup with `CREATE TABLE IF NOT EXISTS` (no Prisma migration: it is app data, not
  adapter schema).
- Writing the attempt row is not in the same transaction as the balance `store()`. This
  is fine: it is a demo trace, not business state. Stated in the README.

### Shared timeline

The backend builds the ordered list from the same items as the log, oldest first:

`GET /api/accounts/:id/timeline` → `{ items: [{ seq, at, kind, fundsOffset, balanceOffset, jobId?, jobState? }] }`

For each item it records the funds and balance offsets that were current at `at`
(the last offset whose `stored_at <= at`, or none).

`GET /api/accounts/:id/timeline/:seq` → the state at that step:
- funds card: the event at `fundsOffset` and its recomputed message (via
  `PgBossFundsStreamFactory.goToOffset`), or "no events yet";
- balance card: the event at `balanceOffset` and the `Balance` view (via
  `AccountBalanceStreamFactory.goToOffset`), or "not calculated yet";
- jobs: every job of the account with its state as of `at`, derived from `created_on`
  and its `job_attempt` rows (`created`, `active (attempt n)`, `waiting retry`,
  `completed`, `failed`);
- `lagEvents`: funds events not yet reflected in the balance (`fundsOffset - lastSourceOffset`).

UI: ◀ ▶ buttons, a slider, and "jump to newest". Three columns: funds, job, balance.

### UI sketch

```
┌ Account [acc-1 ▾] [+ new] ─────────────── worker delay [1500ms] [ ] fail next job ┐
│ Amount [ 100 ] [Deposit] [Withdraw]        Calculated balance: 270 USD  (lag: 1)  │
├ Log (live) ───────────────────────────┬ Time travel ─────────────────────────────┤
│ 12:01:05 balance #3  BalanceCalc 270  │ step 9 / 14   ◀ ▶  ───●──────  [newest]  │
│ 12:01:05 job a1… completed            │ funds #4        job a1…       balance #3 │
│ 12:01:03 job a1… active               │ Withdrawn -30   active        270 (src 3)│
│ 12:01:03 funds #4  FundsWithdrawn -30 │ msg → CalculateBalance        lag: 1     │
│ 12:01:03 job a1… created              │                                          │
└───────────────────────────────────────┴──────────────────────────────────────────┘
```

### API

| Method | Path |
|---|---|
| GET | `/api/health` |
| GET | `/api/accounts` (ids with the latest calculated balance) |
| POST | `/api/accounts/:id/deposit`, `/api/accounts/:id/withdraw`: `{ amount, currency? }` |
| GET | `/api/accounts/:id/balance` |
| GET | `/api/accounts/:id/log?limit=200` |
| GET | `/api/accounts/:id/timeline`, `/api/accounts/:id/timeline/:seq` |
| GET, PUT | `/api/settings`: `{ workerDelayMs, failNextJob }` |

The "Builder-check answers" below and the app README supersede this table (`currency?`, `/timeline/:seq` and `jobState?` are stale).

The worker runs in the backend process.

### Tests

- Unit: `Balance` view handlers; worker logic (skip on duplicate, append on new, throw on
  fail-next) with an in-memory adapter; timeline building from fixed rows (ordering,
  offsets current at each item, job state as of a time).
- Integration (Testcontainers Postgres, like `apps/playground/backend/src/tests`): a
  deposit creates a job in the same transaction; the worker stores `BalanceCalculated`;
  a forced failure is retried and leaves two `job_attempt` rows (`failed`, `succeeded`)
  in order; the timeline never puts a balance event before its funds event.
- Frontend: pure helpers only (formatting, step math), `node:test`.

### Docs

- `apps/pgboss-sample-app/README.md`: run, what to check, API, the job-history limit.
- Link from `docs/guides/outbox.md` (Native pg-boss sink section), `docs/README.md` and
  `llms.txt`.
- Add the app to the layout table in `AGENTS.md`.
- No changeset: the app is private.

### Builder-check answers

- **One currency.** The app uses USD only. Deposit and withdraw take `{ amount }`; there
  is no `currency` input. This removes the currency-mismatch failure path.
- **A job that runs out of retries.** On `key_strict_fifo`, pg-boss 12.38 keeps a
  `failed` job in the unique index `job_i8` on `(name, singleton_key)`, so it blocks that
  account's queue. The app shows this instead of hiding it: the account gets a "stuck"
  badge, and the job row gets a **Retry** button (`POST /api/jobs/:id/retry`, calls
  `boss.retry`). The README explains why the account is blocked. Integration test: a job
  that fails 4 times blocks the next job until Retry.
- **Stable timeline keys.** Each timeline item has a stable `key` built from its source
  (`funds:<offset>`, `balance:<offset>`, `job:<id>:created`,
  `job:<id>:<attempt>:started`, `job:<id>:<attempt>:ended`). The detail call
  is `GET /api/accounts/:id/timeline/:key`. The frontend keeps the current key when the
  list refreshes, so new items do not move the cursor. Ties on time sort as: funds event,
  job created, attempt started, balance event, attempt ended. (The balance `store()`
  commits before the worker writes the attempt's end.)

## Calls I made (owner can change them)

- Stack copied from `apps/playground` (Express, React + Vite, polling 1 s, no SSE).
- Queue `key_strict_fifo` with `orderBy: "stream"` for per-account order.
- Idempotency via `sourceOffset` check in the view.
- Worker delay and fail-next-job controls.
- Withdraw is not blocked by balance.
- Backend port 3100, database `pgboss_sample`.

## Left to the builder

- Component split, styling, exact copy.
- SQL for log and timeline queries (Prisma `$queryRaw` with typed rows).
- How the `pgboss` schema is created (pg-boss `start()` does it).
- Error-handler shape (copy from the playground).
