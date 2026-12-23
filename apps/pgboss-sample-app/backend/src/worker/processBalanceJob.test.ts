import { test, describe } from "node:test";
import * as assert from "node:assert";
import AccountBalanceStreamFactory from "../domain/AccountBalanceStreamFactory.js";
import type { FundsChangedJobData } from "../domain/FundsQueues.js";
import { ValidationError } from "../errors.js";
import { SettingsStore } from "../settings.js";
import InMemoryStorageAdapter from "../tests/InMemoryStorageAdapter.js";
import type { AttemptOutcome, AttemptRecorder } from "./AttemptRecorder.js";
import { processBalanceJob, type BalanceJob } from "./processBalanceJob.js";

type Call =
  | { kind: "start"; jobId: string; attempt: number; accountId: string; sourceOffset: number }
  | { kind: "end"; jobId: string; attempt: number; outcome: AttemptOutcome; error?: string };

function fakeRecorder(calls: Call[]): AttemptRecorder {
  return {
    start: async (a) => {
      calls.push({ kind: "start", ...a });
    },
    end: async (jobId, attempt, outcome, error) => {
      calls.push({ kind: "end", jobId, attempt, outcome, error });
    },
  };
}

function makeJob(offset: number, delta: number, retryCount = 0): BalanceJob {
  const data: FundsChangedJobData = {
    messageId: `m-${offset}`,
    streamType: "funds",
    streamId: "alice",
    offset,
    eventType: delta >= 0 ? "FundsDeposited" : "FundsWithdrawn",
    channel: "event.FundsChanged.CalculateBalance",
    messageType: "FundsChanged",
    capturedAt: "2026-01-01T00:00:00.000Z",
    capturedBy: "test",
    payload: { accountId: "alice", delta, currency: "USD" },
  };
  return { id: `job-${offset}`, retryCount, data };
}

async function seedBalance(
  adapter: InMemoryStorageAdapter,
  amount: number,
  sourceOffset: number,
): Promise<void> {
  const stream = AccountBalanceStreamFactory.create("alice", adapter, adapter);
  stream.appendEventBalanceCalculated({
    amount,
    delta: amount,
    currency: "USD",
    sourceOffset,
  });
  await stream.store();
}

async function loadBalance(adapter: InMemoryStorageAdapter) {
  const stream = await AccountBalanceStreamFactory.get("alice", adapter, adapter);
  return stream.views.Balance;
}

describe("processBalanceJob", () => {
  test("Given balance 0, When job delta 100 offset 0, Then BalanceCalculated amount 100 sourceOffset 0 and attempts [start#1, end#1 succeeded]", async () => {
    const adapter = new InMemoryStorageAdapter();
    const calls: Call[] = [];
    const outcome = await processBalanceJob(makeJob(0, 100), {
      storage: adapter,
      settings: new SettingsStore(),
      attempts: fakeRecorder(calls),
      sleep: async () => {},
    });

    assert.strictEqual(outcome, "succeeded");
    const balance = await loadBalance(adapter);
    assert.strictEqual(balance.amount, 100);
    assert.strictEqual(balance.lastSourceOffset, 0);
    assert.deepStrictEqual(calls, [
      { kind: "start", jobId: "job-0", attempt: 1, accountId: "alice", sourceOffset: 0 },
      { kind: "end", jobId: "job-0", attempt: 1, outcome: "succeeded", error: undefined },
    ]);
  });

  test("Given lastSourceOffset 3, When job offset 3, Then no event appended and outcome 'skipped'", async () => {
    const adapter = new InMemoryStorageAdapter();
    await seedBalance(adapter, 50, 3);
    const calls: Call[] = [];
    const outcome = await processBalanceJob(makeJob(3, 10), {
      storage: adapter,
      settings: new SettingsStore(),
      attempts: fakeRecorder(calls),
      sleep: async () => {},
    });

    assert.strictEqual(outcome, "skipped");
    const balance = await loadBalance(adapter);
    assert.strictEqual(balance.calculations, 1);
    assert.strictEqual(balance.amount, 50);
    assert.strictEqual(calls[1]?.kind === "end" && calls[1].outcome, "skipped");
  });

  test("Given failNextJob true, When job runs, Then it throws, attempt ends 'failed' with the message, and failNextJob is false after", async () => {
    const adapter = new InMemoryStorageAdapter();
    const settings = new SettingsStore();
    settings.update({ failNextJob: true });
    const calls: Call[] = [];

    await assert.rejects(
      processBalanceJob(makeJob(0, 100), {
        storage: adapter,
        settings,
        attempts: fakeRecorder(calls),
        sleep: async () => {},
      }),
      /forced failure \(fail next job\)/,
    );

    assert.strictEqual(settings.get().failNextJob, false);
    assert.deepStrictEqual(calls[1], {
      kind: "end",
      jobId: "job-0",
      attempt: 1,
      outcome: "failed",
      error: "forced failure (fail next job)",
    });
    const balance = await loadBalance(adapter);
    assert.strictEqual(balance.calculations, 0);
  });

  test("Given retryCount 1, When job runs, Then attempt number is 2", async () => {
    const adapter = new InMemoryStorageAdapter();
    const calls: Call[] = [];
    await processBalanceJob(makeJob(0, 10, 1), {
      storage: adapter,
      settings: new SettingsStore(),
      attempts: fakeRecorder(calls),
      sleep: async () => {},
    });

    assert.strictEqual(calls[0]?.kind === "start" && calls[0].attempt, 2);
    assert.strictEqual(calls[1]?.kind === "end" && calls[1].attempt, 2);
  });

  test("Given balance 20, When job delta -50, Then amount -30 (withdraw beyond balance is not clamped)", async () => {
    const adapter = new InMemoryStorageAdapter();
    await seedBalance(adapter, 20, 0);
    await processBalanceJob(makeJob(1, -50), {
      storage: adapter,
      settings: new SettingsStore(),
      attempts: fakeRecorder([]),
      sleep: async () => {},
    });

    const balance = await loadBalance(adapter);
    assert.strictEqual(balance.amount, -30);
    assert.strictEqual(balance.lastSourceOffset, 1);
  });

  test("Given balance 0.1, When job delta 0.2, Then amount 0.3 (rounded to cents)", async () => {
    const adapter = new InMemoryStorageAdapter();
    await seedBalance(adapter, 0.1, 0);
    await processBalanceJob(makeJob(1, 0.2), {
      storage: adapter,
      settings: new SettingsStore(),
      attempts: fakeRecorder([]),
      sleep: async () => {},
    });

    assert.strictEqual((await loadBalance(adapter)).amount, 0.3);
  });

  test("Given workerDelayMs 1500, When job runs, Then sleep was called with 1500 before the stream is stored", async () => {
    const adapter = new InMemoryStorageAdapter();
    const settings = new SettingsStore();
    settings.update({ workerDelayMs: 1500 });
    const sleeps: number[] = [];
    let calculationsAtSleep = -1;

    await processBalanceJob(makeJob(0, 10), {
      storage: adapter,
      settings,
      attempts: fakeRecorder([]),
      sleep: async (ms) => {
        sleeps.push(ms);
        calculationsAtSleep = (await loadBalance(adapter)).calculations;
      },
    });

    assert.deepStrictEqual(sleeps, [1500]);
    assert.strictEqual(calculationsAtSleep, 0);
    assert.strictEqual((await loadBalance(adapter)).calculations, 1);
  });
});

describe("recorder failures", () => {
  test("Given a recorder whose end throws on 'succeeded', When the job runs, Then no 'failed' end is recorded and the event is stored", async () => {
    const adapter = new InMemoryStorageAdapter();
    const calls: Call[] = [];
    const recorder = fakeRecorder(calls);
    const attempts: AttemptRecorder = {
      start: recorder.start,
      end: async (jobId, attempt, outcome, error) => {
        calls.push({ kind: "end", jobId, attempt, outcome, error });
        if (outcome === "succeeded") throw new Error("recorder down");
      },
    };

    await assert.rejects(
      processBalanceJob(makeJob(0, 100), {
        storage: adapter,
        settings: new SettingsStore(),
        attempts,
        sleep: async () => {},
      }),
      /recorder down/,
    );

    assert.strictEqual((await loadBalance(adapter)).amount, 100);
    assert.deepStrictEqual(
      calls.filter((c) => c.kind === "end").map((c) => c.kind === "end" && c.outcome),
      ["succeeded"],
    );
  });

  test("Given the work throws and the recorder end also throws, When the job runs, Then the rejection is the original work error", async () => {
    const attempts: AttemptRecorder = {
      start: async () => {},
      end: async () => {
        throw new Error("recorder down");
      },
    };
    const settings = new SettingsStore();
    settings.update({ failNextJob: true });

    await assert.rejects(
      processBalanceJob(makeJob(0, 100), {
        storage: new InMemoryStorageAdapter(),
        settings,
        attempts,
        sleep: async () => {},
      }),
      /forced failure \(fail next job\)/,
    );
  });
});

describe("SettingsStore", () => {
  test("Given a new SettingsStore, When get, Then defaults are 1500 and false", () => {
    assert.deepStrictEqual(new SettingsStore().get(), { workerDelayMs: 1500, failNextJob: false });
  });

  test("Given SettingsStore, When update workerDelayMs 6000, Then ValidationError", () => {
    const store = new SettingsStore();
    assert.throws(() => store.update({ workerDelayMs: 6000 }), ValidationError);
    assert.throws(() => store.update({ workerDelayMs: -1 }), ValidationError);
  });

  test("Given failNextJob true, When takeFailNext is called twice, Then true then false", () => {
    const store = new SettingsStore();
    store.update({ failNextJob: true });
    assert.strictEqual(store.takeFailNext(), true);
    assert.strictEqual(store.takeFailNext(), false);
  });
});
