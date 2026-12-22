import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { PgBoss } from "pg-boss";
import EvDbStreamCursor from "@eventualize/types/stream/EvDbStreamCursor";
import type IEvDbEventMetadata from "@eventualize/types/events/IEvDbEventMetadata";
import { EvDbPgBossQueues } from "./EvDbPgBossQueues.js";

const metadata: IEvDbEventMetadata = {
  eventType: "Withdrawn",
  streamCursor: new EvDbStreamCursor("funds", "acc-1", 3),
  capturedAt: new Date("2026-01-01T00:00:00Z"),
  capturedBy: "tester",
};

describe("EvDbPgBossQueues", () => {
  test("Given define with key_strict_fifo, Then names lists the queue and orderBy defaults to stream", () => {
    const queues = EvDbPgBossQueues.define({ funds: { policy: "key_strict_fifo" } });
    assert.deepEqual(queues.names, ["funds"]);
    assert.equal(queues.orderByOf("funds"), "stream");
  });

  test("Given define with singleton, Then orderBy defaults to none", () => {
    const queues = EvDbPgBossQueues.define({ s: { policy: "singleton" } });
    assert.equal(queues.orderByOf("s"), "none");
  });

  test("Given define with standard policy and explicit none, Then orderBy is none", () => {
    const queues = EvDbPgBossQueues.define({ a: {}, b: { orderBy: "none" } });
    assert.equal(queues.orderByOf("a"), "stream");
    assert.equal(queues.orderByOf("b"), "none");
  });

  test("When createFromMetadata, Then the message carries channel, type, payload and cursor", () => {
    const queues = EvDbPgBossQueues.define({ funds: { policy: "key_strict_fifo" } });
    const message = queues.createFromMetadata(metadata, "Withdraw", { a: 1 }, "funds");
    assert.equal(message.channel, "funds");
    assert.equal(message.messageType, "Withdraw");
    assert.deepEqual(message.payload, { a: 1 });
    assert.equal(message.streamCursor, metadata.streamCursor);
  });

  test("Given a boss missing one queue, When ensure, Then only the missing queue is created without orderBy", async () => {
    const queues = EvDbPgBossQueues.define({
      funds: { policy: "key_strict_fifo", retryLimit: 3 },
      risk: { policy: "standard" },
    });
    const created: Array<[string, object | undefined]> = [];
    const boss: Pick<PgBoss, "getQueue" | "createQueue"> = {
      getQueue: async (name) =>
        name === "funds"
          ? null
          : ({ name, policy: "standard" } as Awaited<ReturnType<PgBoss["getQueue"]>>),
      createQueue: async (name, options) => {
        created.push([name, options]);
      },
    };
    await queues.ensure(boss);
    assert.deepEqual(created, [["funds", { policy: "key_strict_fifo", retryLimit: 3 }]]);
  });
});
