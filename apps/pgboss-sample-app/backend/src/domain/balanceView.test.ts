import { test, describe } from "node:test";
import * as assert from "node:assert";
import { balanceDefault, balanceOnCalculated } from "./balanceView.js";

describe("balanceOnCalculated", () => {
  test("Given default state, When BalanceCalculated(amount 100, delta 100, sourceOffset 0), Then amount 100, lastSourceOffset 0, calculations 1", () => {
    const next = balanceOnCalculated(balanceDefault, {
      amount: 100,
      delta: 100,
      currency: "USD",
      sourceOffset: 0,
    });
    assert.deepStrictEqual(next, {
      amount: 100,
      currency: "USD",
      lastSourceOffset: 0,
      calculations: 1,
    });
  });

  test("Given state, When handler runs, Then the input state object is unchanged", () => {
    const state = { amount: 5, currency: "USD", lastSourceOffset: 2, calculations: 3 } as const;
    const snapshot = structuredClone(state);
    const next = balanceOnCalculated(state, {
      amount: 80,
      delta: 75,
      currency: "USD",
      sourceOffset: 3,
    });
    assert.deepStrictEqual(state, snapshot);
    assert.notStrictEqual(next, state);
  });
});
