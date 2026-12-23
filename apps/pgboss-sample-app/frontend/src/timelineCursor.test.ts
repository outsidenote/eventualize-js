import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { nextCursor } from "./timelineCursor.js";

describe("nextCursor", () => {
  test("Given keys [a,b,c] and current b, When new key d arrives, Then current stays b", () => {
    assert.equal(nextCursor(["a", "b", "c", "d"], "b", { index: 1 }), "b");
    assert.equal(nextCursor(["a", "b", "c", "d"], "b", "stay"), "b");
  });

  test("Given current c, When next, Then c (end)", () => {
    assert.equal(nextCursor(["a", "b", "c"], "c", "next"), "c");
  });

  test("Given current a, When prev, Then a (start)", () => {
    assert.equal(nextCursor(["a", "b", "c"], "a", "prev"), "a");
  });

  test("Given current b, When next and prev, Then it moves one step", () => {
    assert.equal(nextCursor(["a", "b", "c"], "b", "next"), "c");
    assert.equal(nextCursor(["a", "b", "c"], "b", "prev"), "a");
  });

  test("Given current removed from keys, When nextCursor, Then newest", () => {
    assert.equal(nextCursor(["a", "b"], "gone", "stay"), "b");
    assert.equal(nextCursor(["a", "b"], "gone", "next"), "b");
  });

  test("Given no current, When nextCursor, Then newest", () => {
    assert.equal(nextCursor(["a", "b"], null, "stay"), "b");
  });

  test("Given newest or an index, When nextCursor, Then that key", () => {
    assert.equal(nextCursor(["a", "b", "c"], "a", "newest"), "c");
    assert.equal(nextCursor(["a", "b", "c"], "a", { index: 2 }), "c");
    assert.equal(nextCursor(["a", "b", "c"], "a", { index: 99 }), "c");
    assert.equal(nextCursor(["a", "b", "c"], "c", { index: -4 }), "a");
  });

  test("Given no keys, When nextCursor, Then null", () => {
    assert.equal(nextCursor([], "a", "newest"), null);
  });
});
