import type { BalanceCalculated, FundsDeposited, FundsWithdrawn } from "../domain/events.js";
import type { AttemptOutcome } from "../worker/AttemptRecorder.js";

export type EventRow = {
  readonly streamType: "funds-stream" | "account-balance";
  readonly offset: number;
  readonly eventType: string;
  readonly storedAt: Date;
  readonly payload: FundsDeposited | FundsWithdrawn | BalanceCalculated;
};

export type JobRow = {
  readonly id: string;
  readonly state: "created" | "retry" | "active" | "completed" | "cancelled" | "failed";
  readonly createdOn: Date;
  readonly retryCount: number;
  readonly sourceOffset: number;
};

export type AttemptRow = {
  readonly jobId: string;
  readonly attempt: number;
  readonly startedAt: Date;
  readonly endedAt: Date | null;
  readonly outcome: AttemptOutcome | null;
  readonly error: string | null;
};

export type TimelineKind = "funds" | "balance" | "jobCreated" | "attemptStarted" | "attemptEnded";

export type TimelineItem = {
  readonly key: string;
  /** ISO time (`Date.toISOString()`). */
  readonly at: string;
  readonly kind: TimelineKind;
  readonly label: string;
  /** Last funds-stream offset at or before this item, else `null`. */
  readonly fundsOffset: number | null;
  /** Last account-balance offset at or before this item, else `null`. */
  readonly balanceOffset: number | null;
  readonly jobId: string | null;
  readonly attempt: number | null;
  /** Funds offset this item comes from: set for balance, jobCreated and attempt items; `null` for funds. */
  readonly sourceOffset: number | null;
};

export type JobStateAt =
  "created" | "active" | "waitingRetry" | "completed" | "failed" | "interrupted";
