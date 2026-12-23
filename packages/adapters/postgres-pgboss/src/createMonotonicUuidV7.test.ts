import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createMonotonicUuidV7 } from "./createMonotonicUuidV7.js";

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("createMonotonicUuidV7", () => {
  test("Given 10_000 calls in a tight loop, Then every id is a UUIDv7 and ids are strictly increasing", () => {
    let previous = "";
    for (let i = 0; i < 10_000; i++) {
      const id = createMonotonicUuidV7();
      assert.match(id, UUID_V7);
      assert.ok(id > previous, `${id} should be greater than ${previous}`);
      previous = id;
    }
  });

  test("Given a frozen clock, When called 5_000 times, Then ids stay strictly increasing across counter overflow", (t) => {
    t.mock.method(Date, "now", () => 1_700_000_000_000);
    let previous = "";
    for (let i = 0; i < 5_000; i++) {
      const id = createMonotonicUuidV7();
      assert.match(id, UUID_V7);
      assert.ok(id > previous, `${id} should be greater than ${previous}`);
      previous = id;
    }
  });
});
