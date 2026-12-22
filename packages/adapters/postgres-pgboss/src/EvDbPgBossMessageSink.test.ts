import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { InsertOptions, JobInsert, PgBoss } from "pg-boss";
import EvDbMessage from "@eventualize/types/messages/EvDbMessage";
import EvDbStreamCursor from "@eventualize/types/stream/EvDbStreamCursor";
import EvDbPostgresPrismaClientFactory from "@eventualize/postgres-storage-adapter/EvDbPostgresPrismaClientFactory";
import { EvDbPgBossQueues } from "./EvDbPgBossQueues.js";
import { EvDbPgBossMessageSink } from "./EvDbPgBossMessageSink.js";
import type { EvDbPgBossJobData } from "./EvDbPgBossJobData.js";
import { EvDbPgBossUnroutedChannelError } from "./EvDbPgBossUnroutedChannelError.js";
import { EvDbPgBossJobNotInsertedError } from "./EvDbPgBossJobNotInsertedError.js";

// A real client that is never queried: the fake boss does not call `db`.
const tx = EvDbPostgresPrismaClientFactory.create("postgresql://u:p@localhost:5432/unused");

interface InsertCall {
  readonly name: string;
  readonly jobs: ReadonlyArray<JobInsert>;
  readonly options: InsertOptions | undefined;
}

function createFakeBoss(result?: (jobs: ReadonlyArray<JobInsert>) => string[] | null) {
  const calls: InsertCall[] = [];
  const boss: Pick<PgBoss, "insert"> = {
    async insert(name: string, jobs: JobInsert[], options?: InsertOptions) {
      calls.push({ name, jobs, options });
      return result ? result(jobs) : jobs.map((j) => j.id ?? "");
    },
  };
  return { boss, calls };
}

let offset = 0;
function message(channel: string, streamId = "acc-1", streamType = "funds-stream"): EvDbMessage {
  offset += 1;
  return EvDbMessage.create(
    new EvDbStreamCursor(streamType, streamId, offset),
    "Withdrawn",
    "WithdrawnMsg",
    { amount: offset },
    channel,
    "default",
    crypto.randomUUID(),
    "json",
    new Date("2026-01-01T00:00:00Z"),
    "tester",
    "00-abc-def-01",
    "k=v",
  );
}

const fundsStrict = EvDbPgBossQueues.define({ funds: { policy: "key_strict_fifo" } });
const fundsUnordered = EvDbPgBossQueues.define({ funds: { orderBy: "none" } });
const fundsAndRisk = EvDbPgBossQueues.define({ funds: {}, risk: {} });

function messageIdOf(job: JobInsert): string | undefined {
  if (job.data === undefined || !("messageId" in job.data)) return undefined;
  const { messageId } = job.data;
  return typeof messageId === "string" ? messageId : undefined;
}

function expectedData(m: EvDbMessage): EvDbPgBossJobData {
  return {
    messageId: m.id,
    streamType: m.streamCursor.streamType,
    streamId: m.streamCursor.streamId,
    offset: m.streamCursor.offset,
    eventType: m.eventType,
    channel: m.channel,
    messageType: m.messageType,
    traceparent: m.traceparent,
    tracestate: m.tracestate,
    capturedAt: m.capturedAt.toISOString(),
    capturedBy: m.capturedBy,
    payload: m.payload ?? {},
  };
}

describe("EvDbPgBossMessageSink", () => {
  test("Given queues {funds: key_strict_fifo}, When write 3 messages on funds, Then one insert with 3 ordered jobs keyed by stream", async () => {
    const { boss, calls } = createFakeBoss();
    const sink = EvDbPgBossMessageSink.create(boss, [fundsStrict]);
    const messages = [message("funds"), message("funds"), message("funds")];

    const outbox = await sink.write(tx, messages);

    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call.name, "funds");
    assert.equal(call.options?.returnId, true);
    assert.ok(call.options?.db);
    assert.equal(call.jobs.length, 3);
    call.jobs.forEach((job, i) => {
      assert.equal(job.singletonKey, "funds-stream:acc-1");
      assert.deepEqual(job.data, expectedData(messages[i]));
      if (i > 0) assert.ok((job.id ?? "") > (call.jobs[i - 1].id ?? ""));
    });
    assert.deepEqual(outbox, []);
  });

  test("Given queue with orderBy none, When write, Then jobs have no singletonKey", async () => {
    const { boss, calls } = createFakeBoss();
    const sink = EvDbPgBossMessageSink.create(boss, [fundsUnordered]);

    await sink.write(tx, [message("funds")]);

    assert.equal(calls[0].jobs[0].singletonKey, undefined);
  });

  test("Given messages interleaved on funds and risk, When write, Then one insert per queue keeps append order", async () => {
    const { boss, calls } = createFakeBoss();
    const sink = EvDbPgBossMessageSink.create(boss, [fundsAndRisk]);
    const [f1, r1, f2, r2] = [message("funds"), message("risk"), message("funds"), message("risk")];

    await sink.write(tx, [f1, r1, f2, r2]);

    assert.deepEqual(
      calls.map((c) => c.name),
      ["funds", "risk"],
    );
    assert.deepEqual(
      calls[0].jobs.map((j) => messageIdOf(j)),
      [f1.id, f2.id],
    );
    assert.deepEqual(
      calls[1].jobs.map((j) => messageIdOf(j)),
      [r1.id, r2.id],
    );
  });

  test("Given a message on channel audit in neither list, When write, Then rejects unrouted and insert is never called", async () => {
    const { boss, calls } = createFakeBoss();
    const sink = EvDbPgBossMessageSink.create(boss, [fundsStrict]);

    await assert.rejects(sink.write(tx, [message("funds"), message("audit")]), (error: Error) => {
      assert.ok(error instanceof EvDbPgBossUnroutedChannelError);
      assert.equal(error.channel, "audit");
      assert.equal(error.messageType, "WithdrawnMsg");
      assert.equal(
        error.message,
        'No pg-boss queue or outbox channel for channel "audit" (message type "WithdrawnMsg")',
      );
      return true;
    });
    assert.equal(calls.length, 0);
  });

  test("Given outboxChannels [risk] and a message on risk only, When write, Then no insert and returns that message", async () => {
    const { boss, calls } = createFakeBoss();
    const sink = EvDbPgBossMessageSink.create(boss, [fundsStrict], { outboxChannels: ["risk"] });
    const m = message("risk");

    const outbox = await sink.write(tx, [m]);

    assert.equal(calls.length, 0);
    assert.deepEqual(outbox, [m]);
  });

  test("Given funds in queues and outboxChannels, When write, Then one job and the message is returned", async () => {
    const { boss, calls } = createFakeBoss();
    const sink = EvDbPgBossMessageSink.create(boss, [fundsStrict], { outboxChannels: ["funds"] });
    const m = message("funds");

    const outbox = await sink.write(tx, [m]);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].jobs.length, 1);
    assert.deepEqual(outbox, [m]);
  });

  test("Given alsoWriteOutbox true, When write, Then returns all messages", async () => {
    const { boss, calls } = createFakeBoss();
    const sink = EvDbPgBossMessageSink.create(boss, [fundsAndRisk], {
      outboxChannels: ["funds"],
      alsoWriteOutbox: true,
    });
    const messages = [message("funds"), message("risk")];

    const outbox = await sink.write(tx, messages);

    assert.equal(calls.length, 2);
    assert.deepEqual(outbox, messages);
  });

  test("Given insert returns 2 ids for 3 jobs, When write, Then rejects with JobNotInserted", async () => {
    const { boss } = createFakeBoss((jobs) => jobs.slice(0, 2).map((j) => j.id ?? ""));
    const sink = EvDbPgBossMessageSink.create(boss, [fundsStrict]);

    await assert.rejects(
      sink.write(tx, [message("funds"), message("funds"), message("funds")]),
      (error: Error) => {
        assert.ok(error instanceof EvDbPgBossJobNotInsertedError);
        assert.equal(error.queue, "funds");
        assert.equal(error.expected, 3);
        assert.equal(error.inserted, 2);
        return true;
      },
    );
  });

  test("Given insert returns null, When write, Then rejects with JobNotInserted inserted 0", async () => {
    const { boss } = createFakeBoss(() => null);
    const sink = EvDbPgBossMessageSink.create(boss, [fundsStrict]);

    await assert.rejects(sink.write(tx, [message("funds")]), (error: Error) => {
      assert.ok(error instanceof EvDbPgBossJobNotInsertedError);
      assert.equal(error.inserted, 0);
      return true;
    });
  });

  test("Given no messages, When write, Then insert is never called and returns []", async () => {
    const { boss, calls } = createFakeBoss();
    const sink = EvDbPgBossMessageSink.create(boss, [fundsStrict]);

    assert.deepEqual(await sink.write(tx, []), []);
    assert.equal(calls.length, 0);
  });

  test("Given two queue maps both defining funds, When create, Then throws naming funds", () => {
    const { boss } = createFakeBoss();
    assert.throws(
      () => EvDbPgBossMessageSink.create(boss, [fundsStrict, fundsAndRisk]),
      (error: Error) => error.message.includes("funds"),
    );
  });
});
