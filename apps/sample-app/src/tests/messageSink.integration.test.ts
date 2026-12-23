import * as assert from "node:assert";
import { test, describe, before, after, beforeEach } from "node:test";
import Steps from "./steps.js";
import { EVENT_STORE_TYPE } from "./EVENT_STORE_TYPE.js";
import { TestManager } from "./TestContainerManager/TestManager.js";
import EvDbPostgresPrismaClientFactory from "@eventualize/postgres-storage-adapter/EvDbPostgresPrismaClientFactory";
import EvDbPostgresStorageAdapter from "@eventualize/postgres-storage-adapter/EvDbPostgresStorageAdapter";
import type {
  EvDbPrismaMessageSink,
  EvDbPrismaTransaction,
} from "@eventualize/relational-storage-adapter/EvDbPrismaMessageSink";
import type EvDbMessage from "@eventualize/types/messages/EvDbMessage";

type PostgresClient = ReturnType<typeof EvDbPostgresPrismaClientFactory.create>;

/** Records what it receives and returns the messages chosen by the test. */
class RecordingSink implements EvDbPrismaMessageSink {
  public received: ReadonlyArray<EvDbMessage> = [];

  constructor(private readonly choose: (messages: ReadonlyArray<EvDbMessage>) => EvDbMessage[]) {}

  async write(
    _tx: EvDbPrismaTransaction,
    messages: ReadonlyArray<EvDbMessage>,
  ): Promise<ReadonlyArray<EvDbMessage>> {
    this.received = messages;
    return this.choose(messages);
  }
}

class ThrowingSink implements EvDbPrismaMessageSink {
  constructor(private readonly error: Error) {}

  async write(): Promise<ReadonlyArray<EvDbMessage>> {
    throw this.error;
  }
}

describe("message sink integration (postgres)", () => {
  const testManager = new TestManager();
  const enabled = testManager.supportedDatabases.includes(EVENT_STORE_TYPE.POSTGRES);
  let storeClient: PostgresClient;

  before(async () => {
    await testManager.start();
    if (!enabled) return;
    const connection = testManager.getConnection(EVENT_STORE_TYPE.POSTGRES);
    if (typeof connection !== "string") throw new Error("Postgres connection string is missing");
    storeClient = EvDbPostgresPrismaClientFactory.create(connection);
  });

  beforeEach(async () => {
    if (enabled) await Steps.clearEnvironment(storeClient, EVENT_STORE_TYPE.POSTGRES);
  });

  after(async () => {
    await storeClient?.$disconnect();
    await testManager.stop();
  });

  /** One PointsAdded (2 messages) and one PointsSubtracted (0 messages). */
  const appendTwoEventsWithTwoMessages = (
    adapter: EvDbPostgresStorageAdapter,
    streamId: string,
  ) => {
    const stream = Steps.createPointsStream(streamId, adapter);
    stream.appendEventPointsAdded({ points: 50 });
    stream.appendEventPointsSubtracted({ points: 20 });
    return stream;
  };

  const counts = async () => ({
    events: await storeClient.events.count(),
    outbox: await storeClient.outbox.count(),
  });

  test(
    "Given a sink, When store() with 2 events producing 2 messages, Then sink.write gets both messages in append order and events table has 2 rows",
    { skip: !enabled },
    async () => {
      const sink = new RecordingSink((messages) => [...messages]);
      const adapter = new EvDbPostgresStorageAdapter(storeClient, { messageSink: sink });
      const stream = appendTwoEventsWithTwoMessages(adapter, "sink-1");

      await stream.store();

      assert.deepStrictEqual(
        sink.received.map((m) => m.messageType),
        ["Points Added With Sum Notification", "Points Added With Count Notification"],
      );
      assert.strictEqual((await counts()).events, 2);
    },
  );

  test(
    "Given a sink returning 1 message, When store(), Then outbox has exactly that 1 row",
    { skip: !enabled },
    async () => {
      const sink = new RecordingSink((messages) => messages.slice(1, 2));
      const adapter = new EvDbPostgresStorageAdapter(storeClient, { messageSink: sink });
      const stream = appendTwoEventsWithTwoMessages(adapter, "sink-2");

      await stream.store();

      const rows = await storeClient.outbox.findMany();
      assert.strictEqual(rows.length, 1);
      const [row] = rows;
      assert.ok(row);
      assert.strictEqual(row.message_type, "Points Added With Count Notification");
    },
  );

  test(
    "Given a sink returning [], When store(), Then outbox has 0 rows",
    { skip: !enabled },
    async () => {
      const adapter = new EvDbPostgresStorageAdapter(storeClient, {
        messageSink: new RecordingSink(() => []),
      });
      const stream = appendTwoEventsWithTwoMessages(adapter, "sink-3");

      await stream.store();

      assert.deepStrictEqual(await counts(), { events: 2, outbox: 0 });
    },
  );

  test(
    "Given a sink that throws, When store(), Then it rejects with that error and events and outbox have 0 rows",
    { skip: !enabled },
    async () => {
      const failure = new Error("sink failed");
      const adapter = new EvDbPostgresStorageAdapter(storeClient, {
        messageSink: new ThrowingSink(failure),
      });
      const stream = appendTwoEventsWithTwoMessages(adapter, "sink-4");

      await assert.rejects(stream.store(), failure);

      assert.deepStrictEqual(await counts(), { events: 0, outbox: 0 });
    },
  );

  test(
    'Given a sink and a stream already stored at offset 1, When a second stream instance stores offset 1, Then it rejects with message "OPTIMISTIC_CONCURRENCY_VIOLATION"',
    { skip: !enabled },
    async () => {
      const adapter = new EvDbPostgresStorageAdapter(storeClient, {
        messageSink: new RecordingSink((messages) => [...messages]),
      });
      await appendTwoEventsWithTwoMessages(adapter, "sink-5").store();
      const second = appendTwoEventsWithTwoMessages(adapter, "sink-5");

      await assert.rejects(second.store(), { message: "OPTIMISTIC_CONCURRENCY_VIOLATION" });
    },
  );

  test(
    "Given no sink (EvDbPostgresStorageAdapter without options), When store(), Then outbox rows equal the produced messages",
    { skip: !enabled },
    async () => {
      const adapter = new EvDbPostgresStorageAdapter(storeClient);
      const stream = appendTwoEventsWithTwoMessages(adapter, "sink-6");

      await stream.store();

      assert.deepStrictEqual(await counts(), { events: 2, outbox: 2 });
    },
  );
});
