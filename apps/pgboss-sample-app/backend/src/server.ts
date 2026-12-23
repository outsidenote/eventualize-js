import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { PgBoss } from "pg-boss";
import EvDbPostgresPrismaClientFactory from "@eventualize/postgres-storage-adapter/EvDbPostgresPrismaClientFactory";
import EvDbPostgresStorageAdapter from "@eventualize/postgres-storage-adapter/EvDbPostgresStorageAdapter";
import { EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss/EvDbPgBossMessageSink";
import { ensureAttemptTable, PgAttemptRecorder } from "./db/attemptTable.js";
import { FundsQueues } from "./domain/FundsQueues.js";
import { createApp } from "./http/createApp.js";
import { SettingsStore } from "./settings.js";
import { startWorker } from "./startWorker.js";

const connectionString = process.env.POSTGRES_CONNECTION;
if (!connectionString) throw new Error("POSTGRES_CONNECTION is not set");
const port = Number(process.env.PORT ?? 3100);
// Loopback by default: the API has no auth. Set HOST to expose it on purpose.
const host = process.env.HOST ?? "127.0.0.1";

const pool = new pg.Pool({ connectionString });
const boss = new PgBoss(connectionString);
boss.on("error", (err) => console.error("pg-boss error:", err));
await boss.start();
await ensureAttemptTable(pool);

const prisma = EvDbPostgresPrismaClientFactory.create(connectionString);
const storage = new EvDbPostgresStorageAdapter(prisma, {
  messageSink: EvDbPgBossMessageSink.create(boss, [FundsQueues]),
});
const settings = new SettingsStore();

await startWorker(boss, {
  storage,
  settings,
  attempts: new PgAttemptRecorder(pool),
  sleep: (ms) => sleep(ms),
  pollingIntervalSeconds: 0.5,
});

const server = createApp({ storage, pool, boss, settings }).listen(port, host);
await once(server, "listening");
console.log(`pgboss-sample backend listening on http://${host}:${port}`);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: stopping`);
  server.close();
  await boss.stop({ graceful: true });
  await pool.end();
  await prisma.$disconnect();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
