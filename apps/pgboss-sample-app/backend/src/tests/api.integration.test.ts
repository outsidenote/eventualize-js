import { test, describe, before, after } from "node:test";
import * as assert from "node:assert";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import EvDbPostgresPrismaClientFactory from "@eventualize/postgres-storage-adapter/EvDbPostgresPrismaClientFactory";
import EvDbPostgresStorageAdapter from "@eventualize/postgres-storage-adapter/EvDbPostgresStorageAdapter";
import { EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss/EvDbPgBossMessageSink";
import type { PrismaClient } from "@eventualize/relational-storage-adapter/EvDbPrismaClient";
import { deposit } from "../commands/commands.js";
import type { BalanceState } from "../domain/balanceView.js";
import { FundsQueues } from "../domain/FundsQueues.js";
import PgBossFundsStreamFactory from "../domain/PgBossFundsStreamFactory.js";
import { ensureAttemptTable, PgAttemptRecorder } from "../db/attemptTable.js";
import { readAttemptRows, readEventRows, readJobRows } from "../db/readRows.js";
import { createApp } from "../http/createApp.js";
import { SettingsStore } from "../settings.js";
import { startWorker } from "../startWorker.js";
import type { StepDetail } from "../timeline/stepDetail.js";
import type { JobRow, TimelineItem } from "../timeline/types.js";
import { processBalanceJob } from "../worker/processBalanceJob.js";

const MIGRATIONS_DIR = fileURLToPath(
  new URL(
    "../../../../../packages/adapters/postgres-storage-adapter/prisma/migrations",
    import.meta.url,
  ),
);

/** Applies the same Prisma migrations `prisma migrate deploy` runs. */
async function migrate(connectionString: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const dirs = (await readdir(MIGRATIONS_DIR, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    for (const dir of dirs) {
      await client.query(await readFile(join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8"));
    }
  } finally {
    await client.end();
  }
}

/** Polls `fn` until it returns a value other than `undefined`, or fails after `timeoutMs`. */
async function waitFor<T>(
  fn: () => Promise<T | undefined>,
  timeoutMs = 10_000,
  what = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

type BalanceResponse = { balance: BalanceState | null; lagEvents: number };
type ItemsResponse = { items: TimelineItem[] };
type AccountsResponse = {
  accounts: { id: string; balance: number | null; stuck: boolean }[];
};

const enabled = process.env.TEST_CONTAINER === "true";

describe("pgboss-sample API on Postgres", { skip: !enabled, timeout: 300_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let pool: pg.Pool;
  let boss: PgBoss;
  let prisma: PrismaClient;
  let storage: EvDbPostgresStorageAdapter;
  let server: Server;
  let base: string;
  const settings = new SettingsStore();
  /** The worker calls this. Tests swap it to simulate a broken worker. */
  let processImpl: typeof processBalanceJob = processBalanceJob;

  const post = (path: string, body: string) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
  const postAmount = (account: string, kind: "deposit" | "withdraw", amount: number) =>
    post(`/api/accounts/${account}/${kind}`, JSON.stringify({ amount }));

  async function getJson<T>(path: string): Promise<T> {
    const res = await fetch(`${base}${path}`);
    assert.strictEqual(res.status, 200, `GET ${path} -> ${res.status}`);
    return res.json();
  }

  const balanceOf = (account: string) =>
    getJson<BalanceResponse>(`/api/accounts/${account}/balance`);

  const balanceEvents = async (account: string) =>
    (await readEventRows(pool, account)).filter((e) => e.streamType === "account-balance");

  const jobsInState = async (account: string, state: JobRow["state"], count: number) => {
    const jobs = await readJobRows(pool, account);
    return jobs.filter((j) => j.state === state).length === count ? jobs : undefined;
  };

  before(async () => {
    container = await new PostgreSqlContainer("postgres:18").start();
    const uri = container.getConnectionUri();
    await migrate(uri);
    pool = new pg.Pool({ connectionString: uri });
    boss = new PgBoss(uri);
    boss.on("error", (err) => console.error("pg-boss error", err));
    await boss.start();
    await ensureAttemptTable(pool);
    prisma = EvDbPostgresPrismaClientFactory.create(uri);
    storage = new EvDbPostgresStorageAdapter(prisma, {
      messageSink: EvDbPgBossMessageSink.create(boss, [FundsQueues]),
    });
    settings.update({ workerDelayMs: 0 });
    await startWorker(boss, {
      storage,
      settings,
      attempts: new PgAttemptRecorder(pool),
      sleep: (ms) => sleep(ms),
      pollingIntervalSeconds: 0.5,
      handler: (job, deps) => processImpl(job, deps),
    });
    // First use of Prisma and the app modules is slow on a cold start. Pay it here, not in a test.
    await PgBossFundsStreamFactory.get("warmup", storage, storage);
    const app = createApp({ storage, pool, boss, settings });
    server = app.listen(0);
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    base = `http://127.0.0.1:${address.port}`;
    await getJson<{ ok: boolean }>("/api/health");
  });

  after(async () => {
    if (server) {
      server.closeAllConnections();
      const closed = once(server, "close");
      server.close();
      await closed;
    }
    await boss?.stop({ graceful: false });
    await pool?.end();
    await prisma?.$disconnect();
    await container?.stop();
  });

  test("Given a deposit, Then the funds event and its job exist, and the job's data.offset equals the event offset", async () => {
    const res = await postAmount("acc-tx", "deposit", 100);
    assert.strictEqual(res.status, 200);
    const { offset }: { offset: number } = await res.json();

    const funds = (await readEventRows(pool, "acc-tx")).filter(
      (e) => e.streamType === "funds-stream",
    );
    const jobs = await readJobRows(pool, "acc-tx");
    assert.deepStrictEqual(
      funds.map((e) => e.offset),
      [offset],
    );
    assert.deepStrictEqual(
      jobs.map((j) => j.sourceOffset),
      [offset],
    );
  });

  test("Given the job store would fail (sink with an unknown channel), Then no funds event is stored", async () => {
    const noQueues = new EvDbPostgresStorageAdapter(prisma, {
      messageSink: EvDbPgBossMessageSink.create(boss, []),
    });

    await assert.rejects(deposit(noQueues, "acc-rollback", 10), (err: Error) => {
      assert.strictEqual(err.name, "EvDbPgBossUnroutedChannelError");
      return true;
    });

    assert.deepStrictEqual(await readEventRows(pool, "acc-rollback"), []);
    assert.deepStrictEqual(await readJobRows(pool, "acc-rollback"), []);
  });

  test("Given deposit 100, When the worker runs, Then /balance returns amount 100 and lagEvents 0", async () => {
    assert.strictEqual((await postAmount("acc-bal", "deposit", 100)).status, 200);

    const body = await waitFor(
      async () => {
        const b = await balanceOf("acc-bal");
        return b.balance === null ? undefined : b;
      },
      10_000,
      "balance",
    );

    assert.strictEqual(body.balance?.amount, 100);
    assert.strictEqual(body.lagEvents, 0);
  });

  test("Given five quick deposits of 1..5, Then five BalanceCalculated with sourceOffset ascending and final amount 15", async () => {
    for (const amount of [1, 2, 3, 4, 5]) {
      assert.strictEqual((await postAmount("acc-five", "deposit", amount)).status, 200);
    }

    const events = await waitFor(
      async () => {
        const evs = await balanceEvents("acc-five");
        return evs.length === 5 ? evs : undefined;
      },
      10_000,
      "five balance events",
    );

    const sources = events.map((e) => ("sourceOffset" in e.payload ? e.payload.sourceOffset : -1));
    assert.deepStrictEqual(sources, [0, 1, 2, 3, 4]);
    const body = await balanceOf("acc-five");
    assert.strictEqual(body.balance?.amount, 15);
    assert.strictEqual(body.lagEvents, 0);
  });

  test("Given failNextJob, When deposit, Then two attempt rows: #1 failed, #2 succeeded, and balance is correct", async () => {
    const put = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ failNextJob: true }),
    });
    assert.strictEqual(put.status, 200);
    assert.strictEqual((await postAmount("acc-fail", "deposit", 50)).status, 200);

    const attempts = await waitFor(
      async () => {
        const rows = await readAttemptRows(pool, "acc-fail");
        return rows.length === 2 && rows.every((r) => r.endedAt !== null) ? rows : undefined;
      },
      10_000,
      "two ended attempts",
    );

    assert.deepStrictEqual(
      attempts.map((a) => [a.attempt, a.outcome]),
      [
        [1, "failed"],
        [2, "succeeded"],
      ],
    );
    assert.strictEqual((await balanceOf("acc-fail")).balance?.amount, 50);
  });

  test("Given a worker that always throws (test-only recorder hook), Then the job ends 'failed', the account is stuck, the next deposit's job is not processed; When POST /api/jobs/:id/retry with a working worker, Then both are processed", async () => {
    processImpl = (job, deps) =>
      processBalanceJob(job, {
        ...deps,
        sleep: async () => {
          throw new Error("worker is broken");
        },
      });
    let failedJobId: string;
    try {
      assert.strictEqual((await postAmount("acc-stuck", "deposit", 10)).status, 200);
      const jobs = await waitFor(() => jobsInState("acc-stuck", "failed", 1), 20_000, "failed job");
      failedJobId = jobs[0].id;
      const attempts = await readAttemptRows(pool, "acc-stuck");
      assert.deepStrictEqual(
        attempts.map((a) => [a.attempt, a.outcome]),
        [
          [1, "failed"],
          [2, "failed"],
          [3, "failed"],
          [4, "failed"],
        ],
      );
      const { accounts } = await getJson<AccountsResponse>("/api/accounts");
      assert.strictEqual(accounts.find((a) => a.id === "acc-stuck")?.stuck, true);

      assert.strictEqual((await postAmount("acc-stuck", "deposit", 20)).status, 200);
      await sleep(2000);
      const blocked = await readJobRows(pool, "acc-stuck");
      assert.deepStrictEqual(
        blocked.map((j) => j.state),
        ["failed", "created"],
      );
    } finally {
      processImpl = processBalanceJob;
    }

    // A retry that changes no row (the job left `failed` after the read) is a 409, not a success.
    const noopApp = createApp({
      storage,
      pool,
      boss: { retry: async (_name, id) => ({ jobs: [id].flat(), requested: 1, affected: 0 }) },
      settings,
    }).listen(0);
    try {
      await once(noopApp, "listening");
      const noopAddress = noopApp.address();
      if (noopAddress === null || typeof noopAddress === "string") throw new Error("no port");
      const noop = await fetch(
        `http://127.0.0.1:${noopAddress.port}/api/jobs/${failedJobId}/retry`,
        { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
      );
      assert.strictEqual(noop.status, 409);
    } finally {
      noopApp.closeAllConnections();
      const closed = once(noopApp, "close");
      noopApp.close();
      await closed;
    }

    const retry = await post(`/api/jobs/${failedJobId}/retry`, "{}");
    assert.strictEqual(retry.status, 200);

    await waitFor(() => jobsInState("acc-stuck", "completed", 2), 10_000, "both jobs completed");
    assert.strictEqual((await balanceOf("acc-stuck")).balance?.amount, 30);
    const { accounts } = await getJson<AccountsResponse>("/api/accounts");
    assert.deepStrictEqual(
      accounts.find((a) => a.id === "acc-stuck"),
      { id: "acc-stuck", balance: 30, stuck: false },
    );
  });

  test("Given a completed job, When POST /api/jobs/:id/retry, Then 409 and the job is unchanged", async () => {
    const before = await waitFor(() => jobsInState("acc-bal", "completed", 1), 10_000, "completed");
    const [job] = before;

    assert.strictEqual((await post(`/api/jobs/${job.id}/retry`, "{}")).status, 409);
    assert.deepStrictEqual(await readJobRows(pool, "acc-bal"), before);
    assert.strictEqual(
      (await post("/api/jobs/00000000-0000-4000-8000-000000000000/retry", "{}")).status,
      404,
    );
    assert.strictEqual((await post("/api/jobs/not-a-uuid/retry", "{}")).status, 400);
  });

  test("Given an unknown account, When GET log and timeline, Then 200 with empty lists", async () => {
    const log = await getJson<ItemsResponse>("/api/accounts/nobody/log");
    const timeline = await getJson<ItemsResponse>("/api/accounts/nobody/timeline");

    assert.deepStrictEqual(log.items, []);
    assert.deepStrictEqual(timeline.items, []);
    assert.strictEqual((await fetch(`${base}/api/accounts/nobody/log?limit=0`)).status, 400);
    assert.strictEqual((await fetch(`${base}/api/accounts/nobody/log?limit=1001`)).status, 400);
    assert.strictEqual((await fetch(`${base}/api/accounts/nobody/log?limit=2.5`)).status, 400);
  });

  test("Given amount -5, When POST deposit, Then 400 and no job", async () => {
    assert.strictEqual((await postAmount("acc-neg", "deposit", -5)).status, 400);
    assert.strictEqual((await post("/api/accounts/acc-neg/deposit", "null")).status, 400);
    assert.strictEqual((await post("/api/accounts/acc-neg/withdraw", "[5]")).status, 400);

    assert.deepStrictEqual(await readJobRows(pool, "acc-neg"), []);
    assert.deepStrictEqual(await readEventRows(pool, "acc-neg"), []);
  });

  test("Given a timeline, When GET each key, Then balance view amount never reflects a funds event after the step's fundsOffset", async () => {
    // acc-five: deposits 1..5 at funds offsets 0..4, so the sum up to offset k is (k+1)(k+2)/2.
    const sumUpTo = (offset: number) => ((offset + 1) * (offset + 2)) / 2;
    const { items } = await getJson<ItemsResponse>("/api/accounts/acc-five/timeline");
    assert.ok(items.length >= 5 + 5 + 5);

    let sawBalance = false;
    for (const item of items) {
      const detail = await getJson<StepDetail>(
        `/api/accounts/acc-five/timeline/${encodeURIComponent(item.key)}`,
      );
      assert.strictEqual(detail.item.key, item.key);
      assert.strictEqual(detail.funds?.offset ?? null, item.fundsOffset);
      if (detail.balance === null) {
        assert.strictEqual(detail.lagEvents, (item.fundsOffset ?? -1) + 1);
        continue;
      }
      sawBalance = true;
      const view = detail.balance.view;
      assert.ok(
        view.lastSourceOffset <= (item.fundsOffset ?? -1),
        `${item.key}: balance src #${view.lastSourceOffset} after funds #${item.fundsOffset}`,
      );
      assert.strictEqual(view.amount, sumUpTo(view.lastSourceOffset));
      assert.strictEqual(detail.lagEvents, (item.fundsOffset ?? -1) - view.lastSourceOffset);
    }
    assert.ok(sawBalance);

    const missing = await fetch(`${base}/api/accounts/acc-five/timeline/funds%3A99`);
    assert.strictEqual(missing.status, 404);
  });
});
