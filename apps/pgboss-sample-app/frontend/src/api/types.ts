// Mirrors the backend response types (backend/src/timeline/types.ts, stepDetail.ts, db/readRows.ts).

export type TimelineKind = "funds" | "balance" | "jobCreated" | "attemptStarted" | "attemptEnded";

export type TimelineItem = {
  key: string;
  /** ISO time. */
  at: string;
  kind: TimelineKind;
  label: string;
  fundsOffset: number | null;
  balanceOffset: number | null;
  jobId: string | null;
  attempt: number | null;
  /** Funds offset this item comes from: set for balance, jobCreated and attempt items; `null` for funds. */
  sourceOffset: number | null;
};

export type PgBossJobState = "created" | "retry" | "active" | "completed" | "cancelled" | "failed";

export type JobRow = {
  id: string;
  state: PgBossJobState;
  createdOn: string;
  retryCount: number;
  sourceOffset: number;
};

export type JobStateAt =
  "created" | "active" | "waitingRetry" | "completed" | "failed" | "interrupted";

export type LogResponse = { items: TimelineItem[]; jobs: JobRow[] };

export type AccountSummary = { id: string; balance: number | null; stuck: boolean };

export type BalanceState = {
  amount: number;
  currency: "USD";
  lastSourceOffset: number;
  calculations: number;
};

export type BalanceResponse = { balance: BalanceState | null; lagEvents: number };

export type Settings = { workerDelayMs: number; failNextJob: boolean };

export type FundsCard = {
  offset: number;
  eventType: string;
  payload: { amount: number; currency: "USD" };
  messages: {
    channel: string;
    messageType: string;
    payload: { accountId: string; delta: number };
  }[];
};

export type BalanceCard = {
  offset: number;
  event: { amount: number; delta: number; currency: "USD"; sourceOffset: number };
  view: BalanceState;
};

export type StepDetail = {
  item: TimelineItem;
  funds: FundsCard | null;
  balance: BalanceCard | null;
  jobs: { id: string; sourceOffset: number; state: JobStateAt }[];
  lagEvents: number;
};
