import { test, describe } from "node:test";
import * as assert from "node:assert";
import PgBossFundsStreamFactory from "./PgBossFundsStreamFactory.js";
import { CALCULATE_BALANCE_QUEUE } from "./FundsQueues.js";
import InMemoryStorageAdapter from "../tests/InMemoryStorageAdapter.js";

describe("PgBossFundsStreamFactory messages", () => {
  test("Given a funds stream, When FundsWithdrawn(30) is appended, Then one message on CALCULATE_BALANCE_QUEUE with payload { accountId, delta: -30, currency: 'USD' }", async () => {
    const adapter = new InMemoryStorageAdapter();
    const stream = PgBossFundsStreamFactory.create("alice", adapter, adapter);
    await stream.appendEventFundsWithdrawn({ amount: 30, currency: "USD" });
    await stream.store();

    assert.strictEqual(adapter.storedMessages.length, 1);
    const [message] = adapter.storedMessages;
    assert.strictEqual(message.channel, CALCULATE_BALANCE_QUEUE);
    assert.deepStrictEqual(message.payload, { accountId: "alice", delta: -30, currency: "USD" });
  });

  test("Given a funds stream, When FundsDeposited(50) is appended, Then the message delta is 50 and messageType is 'FundsChanged'", async () => {
    const adapter = new InMemoryStorageAdapter();
    const stream = PgBossFundsStreamFactory.create("bob", adapter, adapter);
    await stream.appendEventFundsDeposited({ amount: 50, currency: "USD" });
    await stream.store();

    assert.strictEqual(adapter.storedMessages.length, 1);
    const [message] = adapter.storedMessages;
    assert.strictEqual(message.messageType, "FundsChanged");
    assert.deepStrictEqual(message.payload, { accountId: "bob", delta: 50, currency: "USD" });
  });
});
