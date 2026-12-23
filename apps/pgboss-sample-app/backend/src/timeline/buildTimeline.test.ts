import { test, describe } from "node:test";
import * as assert from "node:assert";
import { buildLog, buildTimeline } from "./buildTimeline.js";
import type { AttemptRow, EventRow, JobRow, TimelineItem } from "./types.js";

const t = (ms: number): Date => new Date(Date.UTC(2026, 11, 23, 10, 0, 0, ms));

const funds = (offset: number, ms: number, amount = 100): EventRow => ({
  streamType: "funds-stream",
  offset,
  eventType: "FundsDeposited",
  storedAt: t(ms),
  payload: { amount, currency: "USD" },
});

const balance = (offset: number, ms: number, sourceOffset: number): EventRow => ({
  streamType: "account-balance",
  offset,
  eventType: "BalanceCalculated",
  storedAt: t(ms),
  payload: { amount: 100, delta: 100, currency: "USD", sourceOffset },
});

const job = (id: string, ms: number, sourceOffset: number): JobRow => ({
  id,
  state: "completed",
  createdOn: t(ms),
  retryCount: 0,
  sourceOffset,
});

const attempt = (
  jobId: string,
  n: number,
  startMs: number,
  endMs: number | null,
  outcome: AttemptRow["outcome"],
  error: string | null = null,
): AttemptRow => ({
  jobId,
  attempt: n,
  startedAt: t(startMs),
  endedAt: endMs === null ? null : t(endMs),
  outcome,
  error,
});

const byKey = (items: TimelineItem[], key: string): TimelineItem => {
  const found = items.find((i) => i.key === key);
  assert.ok(found, `missing item ${key}`);
  return found;
};

describe("buildTimeline", () => {
  test("Given funds#3, its job, an attempt and balance src #3, When buildTimeline, Then sourceOffset is 3 on job, attempt and balance items and null on funds", () => {
    const items = buildTimeline(
      [funds(3, 0), balance(0, 6, 3)],
      [job("job-1", 1, 3)],
      [attempt("job-1", 1, 5, 7, "succeeded")],
    );
    assert.deepStrictEqual(
      items.map((i) => [i.kind, i.sourceOffset]),
      [
        ["funds", null],
        ["jobCreated", 3],
        ["attemptStarted", 3],
        ["balance", 3],
        ["attemptEnded", 3],
      ],
    );
  });

  test("Given an attempt whose job row is gone, When buildTimeline, Then its sourceOffset is null", () => {
    const items = buildTimeline([], [], [attempt("job-x", 1, 0, 1, "succeeded")]);
    assert.deepStrictEqual(
      items.map((i) => i.sourceOffset),
      [null, null],
    );
  });

  test("Given funds#0 and job created at the same time, When buildTimeline, Then funds item comes first", () => {
    const items = buildTimeline([funds(0, 0)], [job("job-1", 0, 0)], []);
    assert.deepStrictEqual(
      items.map((i) => i.key),
      ["funds:0", "job:job-1:created"],
    );
  });

  test("Given balance#0 stored before attempt#1 ended at the same ms, When buildTimeline, Then order is attemptStarted, balance, attemptEnded", () => {
    const items = buildTimeline([balance(0, 5, 0)], [], [attempt("job-1", 1, 5, 5, "succeeded")]);
    assert.deepStrictEqual(
      items.map((i) => i.kind),
      ["attemptStarted", "balance", "attemptEnded"],
    );
  });

  test("Given funds#0, funds#1, balance#0, When buildTimeline, Then the item for funds#1 has fundsOffset 1 and balanceOffset null if before balance#0", () => {
    const items = buildTimeline([funds(0, 0), funds(1, 1), balance(0, 2, 0)], [], []);
    const f1 = byKey(items, "funds:1");
    assert.strictEqual(f1.fundsOffset, 1);
    assert.strictEqual(f1.balanceOffset, null);
    const b0 = byKey(items, "balance:0");
    assert.strictEqual(b0.fundsOffset, 1);
    assert.strictEqual(b0.balanceOffset, 0);
  });

  test("Given any rows, When buildTimeline, Then no balance item has fundsOffset < its payload.sourceOffset", () => {
    // balance#1 is stamped earlier than its source funds#2 (clock skew between writers).
    const events = [funds(0, 0), funds(1, 10), funds(2, 30), balance(0, 12, 1), balance(1, 25, 2)];
    const items = buildTimeline(events, [job("j1", 10, 1), job("j2", 30, 2)], []);
    for (const ev of events) {
      if (ev.streamType !== "account-balance" || !("sourceOffset" in ev.payload)) continue;
      const item = byKey(items, `balance:${ev.offset}`);
      assert.ok(item.fundsOffset !== null && item.fundsOffset >= ev.payload.sourceOffset, item.key);
    }
  });

  test("Given keys, When the same rows plus one new job are built again, Then earlier keys are unchanged", () => {
    const events = [funds(0, 0), funds(1, 10), balance(0, 12, 0)];
    const jobs = [job("aaaaaaaa-1", 0, 0)];
    const attempts = [attempt("aaaaaaaa-1", 1, 11, 13, "succeeded")];
    const before = buildTimeline(events, jobs, attempts).map((i) => i.key);
    const after = buildTimeline(events, [...jobs, job("bbbbbbbb-2", 10, 1)], attempts).map(
      (i) => i.key,
    );
    for (const key of before) assert.ok(after.includes(key), key);
    assert.strictEqual(after.length, before.length + 1);
  });

  test("Given attempt#1 open and attempt#2 started later, When buildTimeline, Then attempt#1 gets an interrupted ended item at attempt#2 start", () => {
    const items = buildTimeline(
      [],
      [job("job-1", 0, 0)],
      [attempt("job-1", 1, 1, null, null), attempt("job-1", 2, 50, null, null)],
    );
    const ended = byKey(items, "job:job-1:1:ended");
    assert.strictEqual(ended.kind, "attemptEnded");
    assert.strictEqual(ended.at, t(50).toISOString());
    assert.ok(ended.label.includes("interrupted"), ended.label);
    assert.strictEqual(
      items.find((i) => i.key === "job:job-1:2:ended"),
      undefined,
    );
  });

  test("Given a failed attempt, When buildTimeline, Then the ended item label carries the error", () => {
    const items = buildTimeline([], [], [attempt("job-1", 1, 1, 2, "failed", "boom")]);
    const ended = byKey(items, "job:job-1:1:ended");
    assert.ok(ended.label.includes("failed") && ended.label.includes("boom"), ended.label);
    assert.strictEqual(ended.jobId, "job-1");
    assert.strictEqual(ended.attempt, 1);
  });

  test("Given job createdOn 3 ms before its funds event storedAt, When buildTimeline, Then the funds item comes before jobCreated and jobCreated has fundsOffset >= job.sourceOffset", () => {
    const items = buildTimeline([funds(0, 10)], [job("job-1", 7, 0)], []);
    assert.deepStrictEqual(
      items.map((i) => i.key),
      ["funds:0", "job:job-1:created"],
    );
    const created = byKey(items, "job:job-1:created");
    assert.ok(created.fundsOffset !== null && created.fundsOffset >= 0);
    assert.strictEqual(created.at, t(7).toISOString());
  });

  test("Given an attempt stamped before its job's funds event, When buildTimeline, Then attemptStarted comes after jobCreated", () => {
    const items = buildTimeline(
      [funds(0, 10)],
      [job("job-1", 5, 0)],
      [attempt("job-1", 1, 6, 8, "succeeded")],
    );
    assert.deepStrictEqual(
      items.map((i) => i.key),
      ["funds:0", "job:job-1:created", "job:job-1:1:started", "job:job-1:1:ended"],
    );
  });

  test("Given any rows, When buildTimeline, Then no jobCreated item has fundsOffset < its job's sourceOffset", () => {
    const events = [funds(0, 0), funds(1, 10), funds(2, 30)];
    // Each job is stamped a few ms before its funds event (pg-boss clock vs stored_at).
    const jobs = [job("j0", -2, 0), job("j1", 7, 1), job("j2", 29, 2)];
    const items = buildTimeline(events, jobs, []);
    for (const j of jobs) {
      const item = byKey(items, `job:${j.id}:created`);
      assert.ok(item.fundsOffset !== null && item.fundsOffset >= j.sourceOffset, item.key);
    }
  });
});

describe("buildLog", () => {
  test("Given 3 timeline items, When buildLog with limit 2, Then the 2 newest come newest first", () => {
    const items = buildTimeline([funds(0, 0), funds(1, 1), funds(2, 2)], [], []);
    assert.deepStrictEqual(
      buildLog(items, 2).map((i) => i.key),
      ["funds:2", "funds:1"],
    );
  });
});
