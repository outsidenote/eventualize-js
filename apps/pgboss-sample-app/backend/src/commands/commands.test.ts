import { test, describe } from "node:test";
import * as assert from "node:assert";
import { deposit, withdraw } from "./commands.js";
import InMemoryStorageAdapter from "../tests/InMemoryStorageAdapter.js";

describe("funds commands", () => {
  test("Given an empty account, When deposit(100) then withdraw(500), Then offsets 0 and 1 and both events stored (no balance check)", async () => {
    const adapter = new InMemoryStorageAdapter();

    const first = await deposit(adapter, "alice", 100);
    const second = await withdraw(adapter, "alice", 500);

    assert.deepStrictEqual(first, { offset: 0 });
    assert.deepStrictEqual(second, { offset: 1 });
    assert.deepStrictEqual(
      adapter.storedMessages.map((m) => m.payload),
      [
        { accountId: "alice", delta: 100, currency: "USD" },
        { accountId: "alice", delta: -500, currency: "USD" },
      ],
    );
  });
});
