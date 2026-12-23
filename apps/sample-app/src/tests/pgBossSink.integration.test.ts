import * as assert from "node:assert";
import { test, describe, before, after, beforeEach } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { PgBoss } from "pg-boss";
import type { Job } from "pg-boss";
import Steps from "./steps.js";
import { EVENT_STORE_TYPE } from "./EVENT_STORE_TYPE.js";
import { TestManager } from "./TestContainerManager/TestManager.js";
import EvDbPostgresPrismaClientFactory from "@eventualize/postgres-storage-adapter/EvDbPostgresPrismaClientFactory";
import EvDbPostgresStorageAdapter from "@eventualize/postgres-storage-adapter/EvDbPostgresStorageAdapter";
import { EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss/EvDbPgBossMessageSink";
import { EvDbPgBossJobNotInsertedError } from "@eventualize/postgres-pgboss/EvDbPgBossJobNotInsertedError";
import { EvDbPgBossUnroutedChannelError } from "@eventualize/postgres-pgboss/EvDbPgBossUnroutedChannelError";
import type { EvDbPgBossJobData } from "@eventualize/postgres-pgboss/EvDbPgBossJobData";
import type {
  EvDbPrismaMessageSink,
  EvDbPrismaTransaction,
} from "@eventualize/relational-storage-adapter/EvDbPrismaMessageSink";
import type EvDbMessage from "@eventualize/types/messages/EvDbMessage";
import { PgBossNeverCreatedQueues, PgBossTestQueues } from "./PgBossTestQueues.test-support.js";
import PgBossTestStreamFactory from "./PgBossTestStreamFactory.test-support.js";

type PostgresClient = ReturnType<typeof EvDbPostgresPrismaClientFactory.create>;

/** Passes every write to the real sink and records the messages per stream, in append order. */
class RecordingSink implements EvDbPrismaMessageSink {
  public readonly messageIdsByStream = new Map<string, string[]>();

  constructor(private readonly inner: EvDbPrismaMessageSink) {}

  async write(
    tx: EvDbPrismaTransaction,
    messages: ReadonlyArray<EvDbMessage>,
  ): Promise<ReadonlyArray<EvDbMessage>> {
    for (const message of messages) {
      const ids = this.messageIdsByStream.get(message.streamCursor.streamId) ?? [];
      ids.push(message.id);
      this.messageIdsByStream.set(message.streamCursor.streamId, ids);
    }
    return this.inner.write(tx, messages);
  }
}

const WAIT_CAP_MS = 30_000;

describe("pg-boss sink integration (postgres)", () => {
  const testManager = new TestManager();
  const enabled = testManager.supportedDatabases.includes(EVENT_STORE_TYPE.POSTGRES);
  let storeClient: PostgresClient;
  let boss: PgBoss;

  const counts = async () => ({
    events: await storeClient.events.count(),
    outbox: await storeClient.outbox.count(),
  });

  const createStream = (streamId: string, adapter: EvDbPostgresStorageAdapter) =>
    PgBossTestStreamFactory.create(streamId, adapter, adapter);

  const createAdapter = (options: { outboxChannels?: string[]; alsoWriteOutbox?: boolean } = {}) =>
    new EvDbPostgresStorageAdapter(storeClient, {
      messageSink: EvDbPgBossMessageSink.create(
        boss,
        [PgBossTestQueues, PgBossNeverCreatedQueues],
        options,
      ),
    });

  before(async () => {
    await testManager.start();
    if (!enabled) return;
    const connection = testManager.getConnection(EVENT_STORE_TYPE.POSTGRES);
    if (typeof connection !== "string") throw new Error("Postgres connection string is missing");
    storeClient = EvDbPostgresPrismaClientFactory.create(connection);
    boss = new PgBoss(connection);
    await boss.start();
    await PgBossTestQueues.ensure(boss);
  });

  beforeEach(async () => {
    if (!enabled) return;
    await Steps.clearEnvironment(storeClient, EVENT_STORE_TYPE.POSTGRES);
    for (const queue of PgBossTestQueues.names) await boss.deleteAllJobs(queue);
  });

  after(async () => {
    if (enabled) {
      await boss?.stop({ graceful: false });
      await storeClient?.$disconnect();
    }
    await testManager.stop();
  });

  test(
    'Given queue "it-funds" (key_strict_fifo), When store() of 2 events, Then boss.findJobs("it-funds") has 2 jobs with data.messageType per event and outbox count 0',
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-1", createAdapter());
      stream.appendEventFunded({ amount: 10 });
      stream.appendEventFunded({ amount: 20 });

      await stream.store();

      const jobs = await boss.findJobs<EvDbPgBossJobData>("it-funds");
      assert.strictEqual(jobs.length, 2);
      assert.deepStrictEqual(
        jobs.map((j) => j.data.messageType),
        ["Funded", "Funded"],
      );
      assert.deepStrictEqual(
        jobs.map((j) => j.data.payload),
        [{ amount: 10 }, { amount: 20 }],
      );
      assert.deepStrictEqual(await counts(), { events: 2, outbox: 0 });
    },
  );

  test(
    'Given a message on channel "it-missing" whose queue map entry exists but the queue was never created, When store(), Then rejects with an error whose message contains "does not exist" and events count 0',
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-2", createAdapter());
      stream.appendEventMissing({ amount: 1 });

      await assert.rejects(stream.store(), (error: Error) => {
        assert.ok(error.message.includes("does not exist"), `message was: ${error.message}`);
        return true;
      });

      assert.deepStrictEqual(await counts(), { events: 0, outbox: 0 });
    },
  );

  test(
    "Given a job already inserted for it-funds and then a missing queue in the same store(), When store(), Then it rejects and events count 0 and it-funds has 0 jobs",
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-atomic", createAdapter());
      stream.appendEventFunded({ amount: 1 });
      stream.appendEventMissing({ amount: 2 });

      await assert.rejects(stream.store(), (error: Error) => {
        assert.ok(error.message.includes("does not exist"), `message was: ${error.message}`);
        return true;
      });

      assert.deepStrictEqual(await counts(), { events: 0, outbox: 0 });
      assert.strictEqual((await boss.findJobs("it-funds")).length, 0);
    },
  );

  test(
    "Given an unrouted channel, When store(), Then rejects with EvDbPgBossUnroutedChannelError and events count 0 and no jobs",
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-3", createAdapter());
      stream.appendEventFunded({ amount: 5 });
      stream.appendEventUnrouted({ amount: 6 });

      await assert.rejects(stream.store(), EvDbPgBossUnroutedChannelError);

      assert.deepStrictEqual(await counts(), { events: 0, outbox: 0 });
      assert.strictEqual((await boss.findJobs("it-funds")).length, 0);
    },
  );

  test(
    'Given outboxChannels ["it-funds"], When store(), Then 1 job and 1 outbox row per message',
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-4", createAdapter({ outboxChannels: ["it-funds"] }));
      stream.appendEventFunded({ amount: 1 });
      stream.appendEventFunded({ amount: 2 });

      await stream.store();

      assert.strictEqual((await boss.findJobs("it-funds")).length, 2);
      assert.deepStrictEqual(await counts(), { events: 2, outbox: 2 });
    },
  );

  test(
    "Given alsoWriteOutbox true, When store() of 3 messages, Then job count and outbox count both equal the message count",
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-5", createAdapter({ alsoWriteOutbox: true }));
      stream.appendEventFunded({ amount: 1 });
      stream.appendEventFunded({ amount: 2 });
      stream.appendEventOrdered({ seq: 3 });

      await stream.store();

      const jobCount =
        (await boss.findJobs("it-funds")).length + (await boss.findJobs("it-order")).length;
      assert.strictEqual(jobCount, 3);
      assert.deepStrictEqual(await counts(), { events: 3, outbox: 3 });
    },
  );

  test(
    'Given channel "it-outbox-only" listed only in outboxChannels, When store(), Then 1 outbox row, no job in any queue and store() succeeds',
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-6", createAdapter({ outboxChannels: ["it-outbox-only"] }));
      stream.appendEventOutboxOnly({ amount: 7 });

      await stream.store();

      assert.deepStrictEqual(await counts(), { events: 1, outbox: 1 });
      for (const queue of PgBossTestQueues.names) {
        assert.strictEqual((await boss.findJobs(queue)).length, 0, `no job in ${queue}`);
      }
    },
  );

  test(
    'Given "short" queue it-short and 2 messages for it in one store(), When pg-boss drops one on ON CONFLICT, Then rejects with EvDbPgBossJobNotInsertedError (expected 2, inserted 1), events count 0 and it-short has 0 jobs',
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-7", createAdapter());
      stream.appendEventShort({ amount: 1 });
      stream.appendEventShort({ amount: 2 });

      await assert.rejects(stream.store(), (error: Error) => {
        assert.ok(error instanceof EvDbPgBossJobNotInsertedError, `error was: ${error.message}`);
        assert.strictEqual(error.queue, "it-short");
        assert.strictEqual(error.expected, 2);
        assert.strictEqual(error.inserted, 1);
        return true;
      });

      assert.deepStrictEqual(await counts(), { events: 0, outbox: 0 });
      assert.strictEqual((await boss.findJobs("it-short")).length, 0);
    },
  );

  test(
    "Given messages for it-funds and it-order interleaved in one store(), When store(), Then each queue has its jobs in append order",
    { skip: !enabled },
    async () => {
      const stream = createStream("pgb-8", createAdapter());
      stream.appendEventFunded({ amount: 1 });
      stream.appendEventOrdered({ seq: 1 });
      stream.appendEventFunded({ amount: 2 });
      stream.appendEventOrdered({ seq: 2 });
      stream.appendEventFunded({ amount: 3 });

      await stream.store();

      const funds = await boss.findJobs<EvDbPgBossJobData>("it-funds");
      const orders = await boss.findJobs<EvDbPgBossJobData>("it-order");
      assert.deepStrictEqual(
        funds.map((j) => j.data.payload),
        [{ amount: 1 }, { amount: 2 }, { amount: 3 }],
      );
      assert.deepStrictEqual(
        orders.map((j) => j.data.payload),
        [{ seq: 1 }, { seq: 2 }],
      );
      assert.deepStrictEqual(
        funds.map((j) => j.data.offset),
        [1, 3, 5],
      );
      assert.deepStrictEqual(
        orders.map((j) => j.data.offset),
        [2, 4],
      );
      assert.deepStrictEqual(await counts(), { events: 5, outbox: 0 });
    },
  );

  test(
    "Given 3 streams x 10 messages with concurrent workers, random delays and one job failing once, Then each stream's handled messageIds equal its append order",
    { skip: !enabled, timeout: WAIT_CAP_MS + 30_000 },
    async () => {
      const streamCount = 3;
      const perStream = 10;
      const recording = new RecordingSink(EvDbPgBossMessageSink.create(boss, [PgBossTestQueues]));
      const adapter = new EvDbPostgresStorageAdapter(storeClient, { messageSink: recording });
      const streamIds = Array.from({ length: streamCount }, (_, i) => `pgb-order-${i}`);
      for (const streamId of streamIds) {
        const stream = createStream(streamId, adapter);
        for (let seq = 1; seq <= perStream; seq++) stream.appendEventOrdered({ seq });
        await stream.store();
      }

      const handled = new Map<string, string[]>();
      const failedOnce = new Set<string>();
      const failingMessageId = recording.messageIdsByStream.get(streamIds[1] ?? "")?.[4];
      if (failingMessageId === undefined) throw new Error("failing message id not recorded");
      const workerId = await boss.work<EvDbPgBossJobData, void>(
        "it-order",
        { localConcurrency: 4 },
        async ([job]: Job<EvDbPgBossJobData>[]) => {
          await sleep(Math.floor(Math.random() * 21));
          if (job === undefined) throw new Error("worker got an empty batch");
          const { streamId, messageId } = job.data;
          if (messageId === failingMessageId && !failedOnce.has(messageId)) {
            failedOnce.add(messageId);
            throw new Error("planned one-time failure");
          }
          const ids = handled.get(streamId) ?? [];
          ids.push(messageId);
          handled.set(streamId, ids);
        },
      );

      try {
        const deadline = Date.now() + WAIT_CAP_MS;
        let completed = 0;
        while (Date.now() < deadline) {
          const jobs = await boss.findJobs("it-order");
          completed = jobs.filter((j) => j.state === "completed").length;
          if (completed === streamCount * perStream) break;
          await sleep(200);
        }
        assert.strictEqual(completed, streamCount * perStream, "all jobs reach completed in time");
      } finally {
        await boss.offWork("it-order", { id: workerId });
      }

      assert.ok(failedOnce.has(failingMessageId), "the planned failure happened");
      for (const streamId of streamIds) {
        assert.deepStrictEqual(
          handled.get(streamId),
          recording.messageIdsByStream.get(streamId),
          `handled order of ${streamId}`,
        );
      }
    },
  );
});
