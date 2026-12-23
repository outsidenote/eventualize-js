import { test, describe } from "node:test";
import * as assert from "node:assert";
import type { PgBoss, Queue } from "pg-boss";
import { CALCULATE_BALANCE_QUEUE, FundsQueues } from "./FundsQueues.js";

describe("FundsQueues", () => {
  test("Given the queue map, When orderByOf is called, Then jobs are ordered by stream", () => {
    assert.strictEqual(FundsQueues.orderByOf(CALCULATE_BALANCE_QUEUE), "stream");
  });

  test("Given the queue map, When ensure runs, Then the queue is created with key_strict_fifo, retryLimit 3 and expireInSeconds 60", async () => {
    const created: Array<{ name: string; options: Omit<Queue, "name"> | undefined }> = [];
    const boss: Pick<PgBoss, "getQueue" | "createQueue"> = {
      getQueue: async () => null,
      createQueue: async (name, options) => {
        created.push({ name, options });
      },
    };
    await FundsQueues.ensure(boss);
    assert.deepStrictEqual(created, [
      {
        name: CALCULATE_BALANCE_QUEUE,
        options: { policy: "key_strict_fifo", retryLimit: 3, expireInSeconds: 60 },
      },
    ]);
  });
});
