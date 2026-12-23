# pg-boss Sample App

A local demo of the [native pg-boss sink](../../docs/guides/outbox.md#native-pg-boss-sink-postgres)
(design: [ADR 0006](../../docs/adr/0006-native-pgboss-sink.md)).
A deposit or withdraw stores a funds event and a pg-boss job in one `store()`
transaction. A worker takes the job, calculates the balance into a separate
`account-balance` stream, and records each attempt in `pgboss_sample.job_attempt`.
The UI shows a live log and a step-by-step timeline of that flow.

## Run

Needs Docker (for the Postgres in the root `docker-compose.yml`).

```bash
pnpm build                # once; workspace packages resolve from dist/
pnpm pgboss-sample:dev    # Postgres, backend :3100, UI http://localhost:5174
```

The script starts Postgres, creates the database `pgboss_sample`, runs the
adapter migrations and starts the backend and the Vite dev server. Read
[`scripts/pgboss-sample/dev.sh`](../../scripts/pgboss-sample/dev.sh).

## What to check

- Deposit: the log shows the funds event, job created, attempt started, balance
  event and attempt ended, in that order.
- The balance updates after the worker delay.
- In the timeline, the lag goes from 1 to 0 when the balance event is stored.
- "Fail next job" shows a failed attempt, then a succeeded retry.

## Settings

| Setting         | Values                                                           | Default |
| --------------- | ---------------------------------------------------------------- | ------- |
| `workerDelayMs` | integer 0 to 5000. Pause inside each attempt.                    | 1500    |
| `failNextJob`   | boolean. One shot: the next attempt fails, then the flag resets. | `false` |

Settings live in memory in the backend.

## API

The backend listens on `127.0.0.1:3100` by default. The API has no auth, so it
does not listen on other network interfaces. Set `HOST` (for example `0.0.0.0`)
only if you mean to expose it. Failed attempts show their error message in the
log; keep the API local so only you see it. Errors return JSON `{ error }`: 400 for bad
input, 404 for an unknown id, 409 for a conflict, 500 `{ error: "internal error" }`
for anything else (the details go to the server log).

Input rules:

- Account id (`:id` in `/api/accounts/:id/...`): matches `^[a-zA-Z0-9_-]{1,64}$`.
- `amount`: a finite number, greater than 0, at most 1e12, with at most 2 decimals.

| Route                                 | What                                                                                                                                                             |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`                     | `{ ok: true }`                                                                                                                                                   |
| `GET /api/accounts`                   | `{ accounts }`: known accounts with their balance                                                                                                                |
| `POST /api/accounts/:id/deposit`      | Deposit. Body: JSON object with `amount`                                                                                                                         |
| `POST /api/accounts/:id/withdraw`     | Withdraw. Same body                                                                                                                                              |
| `GET /api/accounts/:id/balance`       | `{ balance, lagEvents }`. `balance` is `null` before the first balance event. `lagEvents` is funds events not yet in the balance                                 |
| `GET /api/accounts/:id/log`           | `{ items, jobs }`: the live log. `?limit` is an integer from 1 to 1000, default 200                                                                              |
| `GET /api/accounts/:id/timeline`      | `{ items }`: the step-by-step timeline                                                                                                                           |
| `GET /api/accounts/:id/timeline/:key` | Detail of one step                                                                                                                                               |
| `GET /api/settings`                   | Current settings                                                                                                                                                 |
| `PUT /api/settings`                   | Update `workerDelayMs` and/or `failNextJob`. Returns the new settings. 400 if `workerDelayMs` is outside 0 to 5000                                               |
| `POST /api/jobs/:id/retry`            | Retry a failed job. 400 if `:id` is not a UUID, 404 if the job is unknown, 409 if the job is not `failed` (also when it left `failed` before pg-boss retried it) |

## The queue

Queue `event.FundsChanged.CalculateBalance` uses `key_strict_fifo`,
`retryLimit: 3`, `expireInSeconds: 60` and `orderBy: "stream"`. The worker runs
up to 4 jobs at once, so different accounts run in parallel. Jobs of one account
still run one at a time, in order.

The app creates the queue only when it does not exist. If you ran an older
version of the app, the queue keeps its old options; drop the database (or the
queue) to get `expireInSeconds: 60`.

A job that ends `failed` blocks that account. On `key_strict_fifo`, the pg-boss
12.38 unique index on `(name, singleton_key)` also covers the `failed` state.
So no later job of the same account runs until you retry or remove the failed
one. Other accounts keep running. The UI shows a stuck badge and a Retry button
for the blocked account.

## The `job_attempt` table

The worker writes one row per attempt to `pgboss_sample.job_attempt`: job id,
attempt number, account, source offset, start and end times, outcome and error.
The app creates the table on start. It is not a Prisma migration.

These writes are not in the balance `store()` transaction. The table is a demo
trace, not business state.

If the process is killed mid-attempt, the row has no end time and the job stays
`active`. The account is blocked until the job expires: 60 seconds after the
attempt started, plus up to one pg-boss supervise pass (every 60 seconds by
default), so about 1 to 2 minutes. Then pg-boss moves the job to `retry` and a
worker runs the next attempt. From then on, the UI shows the open attempt as
interrupted. Until then, the open attempt shows as started, with no end.

## Timeline order

Steps follow list order, not the `at` time. A job or balance item never sorts
before its funds event, even when the clocks differ by a few milliseconds.

## Tests

```bash
TEST_CONTAINER=true node --import tsx --test apps/pgboss-sample-app/backend/src/tests/api.integration.test.ts
```

Needs Docker. It starts its own Postgres with Testcontainers.
