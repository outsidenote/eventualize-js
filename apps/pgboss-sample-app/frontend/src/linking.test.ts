import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { JobRow, TimelineItem } from "./api/types.js";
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
  ...over,
});
const jobs: JobRow[] = [
  {
    id: "j1",
    state: "completed",
    createdOn: "2026-12-23T10:00:00.000Z",
    retryCount: 0,
    sourceOffset: 4,
  },
];

describe("sourceOffsetOf", () => {
  test("Given a funds item, When linked, Then its own offset", () => {
    assert.equal(sourceOffsetOf(item({ key: "funds:4" }), jobs), 4);
  });

  test("Given a job item, When linked, Then the job source offset", () => {
    assert.equal(sourceOffsetOf(item({ kind: "attemptStarted", jobId: "j1" }), jobs), 4);
    assert.equal(sourceOffsetOf(item({ kind: "jobCreated", jobId: "nope" }), jobs), null);
  });

  test("Given a balance item, When linked, Then the src in its label", () => {
    const b = item({ kind: "balance", label: "BalanceCalculated 270 (src #4)" });
    assert.equal(sourceOffsetOf(b, jobs), 4);
  });
});
