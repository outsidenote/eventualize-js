import { test, describe } from "node:test";
import * as assert from "node:assert";
import { jobStateAt } from "./jobStateAt.js";
import { buildTimeline } from "./buildTimeline.js";
import type { AttemptRow, JobRow } from "./types.js";

const t = (ms: number): Date => new Date(Date.UTC(2026, 11, 23, 10, 0, 0, ms));

const job = (state: JobRow["state"], retryCount = 0): JobRow => ({
  id: "job-1",
  state,
  createdOn: t(0),
  retryCount,
  sourceOffset: 0,
});

const attempt = (
  n: number,
  startMs: number,
  endMs: number | null,
  outcome: AttemptRow["outcome"],
): AttemptRow => ({
  jobId: "job-1",
  attempt: n,
  startedAt: t(startMs),
  endedAt: endMs === null ? null : t(endMs),
  outcome,
  error: outcome === "failed" ? "boom" : null,
});

describe("jobStateAt", () => {
  test("Given at before createdOn, When jobStateAt, Then null", () => {
    assert.strictEqual(jobStateAt(job("created"), [], t(-1)), null);
  });

  test("Given a job with no attempt yet, When jobStateAt, Then 'created'", () => {
    assert.strictEqual(jobStateAt(job("created"), [], t(5)), "created");
  });

  test("Given attempt#1 failed and attempt#2 succeeded, When jobStateAt between them, Then 'waitingRetry'", () => {
    const attempts = [attempt(1, 10, 20, "failed"), attempt(2, 100, 110, "succeeded")];
    assert.strictEqual(jobStateAt(job("completed", 1), attempts, t(50)), "waitingRetry");
    assert.strictEqual(jobStateAt(job("completed", 1), attempts, t(15)), "active");
    assert.strictEqual(jobStateAt(job("completed", 1), attempts, t(110)), "completed");
  });

  test("Given attempt#1 open (endedAt null) and attempt#2 started later, When jobStateAt after attempt#2 start, Then attempt#1 is reported 'interrupted' in its own ended item and the job is 'active'", () => {
    const attempts = [attempt(1, 10, null, null), attempt(2, 100, null, null)];
    const items = buildTimeline([], [job("active", 1)], attempts);
    const ended = items.find((i) => i.key === "job:job-1:1:ended");
    assert.ok(ended?.label.includes("interrupted"), ended?.label);
    assert.strictEqual(jobStateAt(job("active", 1), attempts, t(150)), "active");
  });

  test("Given job state 'failed' and 4 failed attempts, When jobStateAt after the last, Then 'failed'", () => {
    const attempts = [1, 2, 3, 4].map((n) => attempt(n, n * 100, n * 100 + 10, "failed"));
    assert.strictEqual(jobStateAt(job("failed", 3), attempts, t(1000)), "failed");
    assert.strictEqual(jobStateAt(job("failed", 3), attempts, t(250)), "waitingRetry");
  });

  test("Given the last attempt never ended and the job is completed, When jobStateAt after it started, Then 'interrupted'", () => {
    const attempts = [attempt(1, 10, null, null)];
    assert.strictEqual(jobStateAt(job("completed"), attempts, t(50)), "interrupted");
  });

  test("Given an attempt for another job, When jobStateAt, Then it is ignored", () => {
    const other: AttemptRow = { ...attempt(1, 10, 20, "succeeded"), jobId: "job-2" };
    assert.strictEqual(jobStateAt(job("created"), [other], t(50)), "created");
  });

  test("Given a skipped attempt, When jobStateAt after it ended, Then 'completed'", () => {
    assert.strictEqual(
      jobStateAt(job("completed"), [attempt(1, 10, 20, "skipped")], t(50)),
      "completed",
    );
  });
});
