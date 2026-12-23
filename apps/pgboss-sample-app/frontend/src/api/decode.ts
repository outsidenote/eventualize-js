import type {
  AccountSummary,
  BalanceCard,
  BalanceResponse,
  BalanceState,
  FundsCard,
  JobRow,
  LogResponse,
  Settings,
  StepDetail,
  TimelineItem,
} from "./types.js";

// Typed decoders for the JSON boundary: `res.json()` is `any`, so every value is narrowed here.

export class DecodeError extends Error {
  constructor(what: string) {
    super(`unexpected response: ${what}`);
    this.name = "DecodeError";
  }
}

function field(v: object, key: string): unknown {
  return Reflect.get(v, key);
}

function obj(v: unknown, what: string): object {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new DecodeError(what);
  return v;
}

function str(v: object, key: string): string {
  const x = field(v, key);
  if (typeof x !== "string") throw new DecodeError(key);
  return x;
}

function num(v: object, key: string): number {
  const x = field(v, key);
  if (typeof x !== "number") throw new DecodeError(key);
  return x;
}

function bool(v: object, key: string): boolean {
  const x = field(v, key);
  if (typeof x !== "boolean") throw new DecodeError(key);
  return x;
}

function numOrNull(v: object, key: string): number | null {
  const x = field(v, key);
  if (x === null) return null;
  if (typeof x !== "number") throw new DecodeError(key);
  return x;
}

function strOrNull(v: object, key: string): string | null {
  const x = field(v, key);
  if (x === null) return null;
  if (typeof x !== "string") throw new DecodeError(key);
  return x;
}

function list<T>(v: object, key: string, item: (x: unknown) => T): T[] {
  const x = field(v, key);
  if (!Array.isArray(x)) throw new DecodeError(key);
  return x.map(item);
}

function oneOf<T extends string>(v: object, key: string, allowed: readonly T[]): T {
  const x = str(v, key);
  const hit = allowed.find((a) => a === x);
  if (hit === undefined) throw new DecodeError(`${key}=${x}`);
  return hit;
}

function usd(v: object, key: string): "USD" {
  return oneOf(v, key, ["USD"]);
}

const KINDS = ["funds", "balance", "jobCreated", "attemptStarted", "attemptEnded"] as const;
const JOB_STATES = ["created", "retry", "active", "completed", "cancelled", "failed"] as const;
const JOB_STATES_AT = [
  "created",
  "active",
  "waitingRetry",
  "completed",
  "failed",
  "interrupted",
] as const;

export function decodeTimelineItem(x: unknown): TimelineItem {
  const v = obj(x, "timeline item");
  return {
    key: str(v, "key"),
    at: str(v, "at"),
    kind: oneOf(v, "kind", KINDS),
    label: str(v, "label"),
    fundsOffset: numOrNull(v, "fundsOffset"),
    balanceOffset: numOrNull(v, "balanceOffset"),
    jobId: strOrNull(v, "jobId"),
    attempt: numOrNull(v, "attempt"),
    sourceOffset: numOrNull(v, "sourceOffset"),
  };
}

function decodeJob(x: unknown): JobRow {
  const v = obj(x, "job");
  return {
    id: str(v, "id"),
    state: oneOf(v, "state", JOB_STATES),
    createdOn: str(v, "createdOn"),
    retryCount: num(v, "retryCount"),
    sourceOffset: num(v, "sourceOffset"),
  };
}

function decodeBalanceState(x: unknown): BalanceState {
  const v = obj(x, "balance state");
  return {
    amount: num(v, "amount"),
    currency: usd(v, "currency"),
    lastSourceOffset: num(v, "lastSourceOffset"),
    calculations: num(v, "calculations"),
  };
}

export function decodeLog(x: unknown): LogResponse {
  const v = obj(x, "log");
  return { items: list(v, "items", decodeTimelineItem), jobs: list(v, "jobs", decodeJob) };
}

export function decodeTimeline(x: unknown): TimelineItem[] {
  return list(obj(x, "timeline"), "items", decodeTimelineItem);
}

export function decodeAccounts(x: unknown): AccountSummary[] {
  return list(obj(x, "accounts"), "accounts", (a) => {
    const v = obj(a, "account");
    return { id: str(v, "id"), balance: numOrNull(v, "balance"), stuck: bool(v, "stuck") };
  });
}

export function decodeBalance(x: unknown): BalanceResponse {
  const v = obj(x, "balance response");
  const raw = field(v, "balance");
  return {
    balance: raw === null ? null : decodeBalanceState(raw),
    lagEvents: num(v, "lagEvents"),
  };
}

export function decodeSettings(x: unknown): Settings {
  const v = obj(x, "settings");
  return { workerDelayMs: num(v, "workerDelayMs"), failNextJob: bool(v, "failNextJob") };
}

function decodeFunds(x: unknown): FundsCard {
  const v = obj(x, "funds card");
  const payload = obj(field(v, "payload"), "funds payload");
  return {
    offset: num(v, "offset"),
    eventType: str(v, "eventType"),
    payload: { amount: num(payload, "amount"), currency: usd(payload, "currency") },
    messages: list(v, "messages", (m) => {
      const mv = obj(m, "message");
      const p = obj(field(mv, "payload"), "message payload");
      return {
        channel: str(mv, "channel"),
        messageType: str(mv, "messageType"),
        payload: { accountId: str(p, "accountId"), delta: num(p, "delta") },
      };
    }),
  };
}

function decodeBalanceCard(x: unknown): BalanceCard {
  const v = obj(x, "balance card");
  const e = obj(field(v, "event"), "balance event");
  return {
    offset: num(v, "offset"),
    event: {
      amount: num(e, "amount"),
      delta: num(e, "delta"),
      currency: usd(e, "currency"),
      sourceOffset: num(e, "sourceOffset"),
    },
    view: decodeBalanceState(field(v, "view")),
  };
}

export function decodeStepDetail(x: unknown): StepDetail {
  const v = obj(x, "step detail");
  const funds = field(v, "funds");
  const balance = field(v, "balance");
  return {
    item: decodeTimelineItem(field(v, "item")),
    funds: funds === null ? null : decodeFunds(funds),
    balance: balance === null ? null : decodeBalanceCard(balance),
    jobs: list(v, "jobs", (j) => {
      const jv = obj(j, "step job");
      return {
        id: str(jv, "id"),
        sourceOffset: num(jv, "sourceOffset"),
        state: oneOf(jv, "state", JOB_STATES_AT),
      };
    }),
    lagEvents: num(v, "lagEvents"),
  };
}
