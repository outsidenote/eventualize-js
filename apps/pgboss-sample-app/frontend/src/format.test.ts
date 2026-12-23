import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatAmount, isNegative } from "./format.js";

describe("format", () => {
  test("Given -30, When formatAmount, Then '-30.00 USD' and isNegative true", () => {
    assert.equal(formatAmount(-30), "-30.00 USD");
    assert.equal(isNegative(-30), true);
  });

  test("Given 270.5, When formatAmount, Then two decimals", () => {
    assert.equal(formatAmount(270.5), "270.50 USD");
    assert.equal(isNegative(270.5), false);
  });

  test("Given 0, When isNegative, Then false", () => {
    assert.equal(formatAmount(0), "0.00 USD");
    assert.equal(isNegative(0), false);
  });
});
