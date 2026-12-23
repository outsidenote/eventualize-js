import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TimelineItem } from "./api/types.js";
import { sourceOffsetOf } from "./linking.js";

const item = (over: Partial<TimelineItem>): TimelineItem => ({
  key: "k",
  at: "2026-12-23T10:00:00.000Z",
  kind: "funds",
  label: "",
  fundsOffset: null,
  balanceOffset: null,
  jobId: null,
  attempt: null,
  sourceOffset: null,
  ...over,
});

describe("sourceOffsetOf", () => {
  test("Given a funds item, When linked, Then its own offset", () => {
    assert.equal(sourceOffsetOf(item({ key: "funds:4" })), 4);
  });

  test("Given a job or attempt item, When linked, Then its sourceOffset", () => {
    assert.equal(sourceOffsetOf(item({ kind: "jobCreated", jobId: "j1", sourceOffset: 4 })), 4);
    assert.equal(sourceOffsetOf(item({ kind: "attemptStarted", jobId: "j1", sourceOffset: 4 })), 4);
    assert.equal(sourceOffsetOf(item({ kind: "attemptEnded", jobId: "gone" })), null);
  });

  test("Given a balance item, When linked, Then its sourceOffset, not the label", () => {
    const b = item({ kind: "balance", label: "BalanceCalculated 270 (src #9)", sourceOffset: 4 });
    assert.equal(sourceOffsetOf(b), 4);
  });
});
