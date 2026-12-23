import { test, describe } from "node:test";
import * as assert from "node:assert";
import { parseAccountId, parseAmount } from "./validation.js";
import { ValidationError } from "../errors.js";

describe("parseAmount", () => {
  for (const bad of [0, -5, "10", Number.NaN, 1e13, 10.005, undefined]) {
    test(`Given amount ${String(bad)}, When parseAmount, Then ValidationError`, () => {
      assert.throws(() => parseAmount({ amount: bad }), ValidationError);
    });
  }

  test("Given a body without amount, When parseAmount, Then ValidationError", () => {
    assert.throws(() => parseAmount({}), ValidationError);
  });

  test("Given amount 10.25, When parseAmount, Then 10.25", () => {
    assert.strictEqual(parseAmount({ amount: 10.25 }), 10.25);
  });

  test("Given amount 1e12, When parseAmount, Then 1e12", () => {
    assert.strictEqual(parseAmount({ amount: 1e12 }), 1e12);
  });
});

describe("parseAccountId", () => {
  test("Given account 'a b', When parseAccountId, Then ValidationError", () => {
    assert.throws(() => parseAccountId("a b"), ValidationError);
  });

  test("Given a 65-char account, When parseAccountId, Then ValidationError", () => {
    assert.throws(() => parseAccountId("a".repeat(65)), ValidationError);
  });

  test("Given account 'alice-1_x', When parseAccountId, Then it is returned", () => {
    assert.strictEqual(parseAccountId("alice-1_x"), "alice-1_x");
  });
});
