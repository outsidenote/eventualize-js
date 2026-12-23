import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DecodeError, decodeTimelineItem } from "./decode.js";

const raw = {
  key: "balance:0",
  at: "2026-12-23T10:00:00.000Z",
  kind: "balance",
  label: "BalanceCalculated 100 (src #4)",
  fundsOffset: 4,
  balanceOffset: 0,
  jobId: null,
  attempt: null,
  sourceOffset: 4,
};

describe("decodeTimelineItem", () => {
  test("Given an item with sourceOffset 4, When decoded, Then sourceOffset is 4", () => {
    assert.equal(decodeTimelineItem(raw).sourceOffset, 4);
  });

  test("Given an item with sourceOffset null, When decoded, Then sourceOffset is null", () => {
    assert.equal(
      decodeTimelineItem({ ...raw, kind: "funds", sourceOffset: null }).sourceOffset,
      null,
    );
  });

  test("Given an item without sourceOffset, When decoded, Then DecodeError", () => {
    const { sourceOffset: _sourceOffset, ...missing } = raw;
    assert.throws(() => decodeTimelineItem(missing), DecodeError);
  });
});
