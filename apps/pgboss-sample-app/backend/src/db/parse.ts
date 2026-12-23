import type {
  BalanceCalculated,
  FundsChangedPayload,
  FundsDeposited,
  FundsWithdrawn,
} from "../domain/events.js";
import type { AttemptOutcome } from "../worker/AttemptRecorder.js";
import type { JobRow } from "../timeline/types.js";

/** A raw SQL row: column values are checked by the helpers below before use. */
export type SqlRow = Record<string, unknown>;

export class RowParseError extends Error {
  constructor(column: string, value: unknown) {
    super(`unexpected value in column "${column}": ${JSON.stringify(value)}`);
    this.name = "RowParseError";
  }
}

export function str(row: SqlRow, column: string): string {
  const v = row[column];
  if (typeof v !== "string") throw new RowParseError(column, v);
  return v;
}

export function strOrNull(row: SqlRow, column: string): string | null {
  const v = row[column];
  return v === null ? null : str(row, column);
}

/** An int column. `bigint` arrives as a string from `pg`. */
export function int(row: SqlRow, column: string): number {
  const v = row[column];
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n)) throw new RowParseError(column, v);
  return n;
}

export function bool(row: SqlRow, column: string): boolean {
  const v = row[column];
  if (typeof v !== "boolean") throw new RowParseError(column, v);
  return v;
}

export function date(row: SqlRow, column: string): Date {
  const v = row[column];
  if (!(v instanceof Date)) throw new RowParseError(column, v);
  return v;
}

export function dateOrNull(row: SqlRow, column: string): Date | null {
  return row[column] === null ? null : date(row, column);
}

const JOB_STATES: ReadonlyArray<JobRow["state"]> = [
  "created",
  "retry",
  "active",
  "completed",
  "cancelled",
  "failed",
];

export function jobState(row: SqlRow, column: string): JobRow["state"] {
  const v = row[column];
  const state = JOB_STATES.find((s) => s === v);
  if (state === undefined) throw new RowParseError(column, v);
  return state;
}

const OUTCOMES: ReadonlyArray<AttemptOutcome> = ["succeeded", "failed", "skipped"];

export function outcomeOrNull(row: SqlRow, column: string): AttemptOutcome | null {
  const v = row[column];
  if (v === null) return null;
  const outcome = OUTCOMES.find((o) => o === v);
  if (outcome === undefined) throw new RowParseError(column, v);
  return outcome;
}

const isObject = (v: unknown): v is object => typeof v === "object" && v !== null;

const isUsd = (v: object): boolean => "currency" in v && v.currency === "USD";

/** `FundsDeposited` and `FundsWithdrawn` share one shape. */
export function isFundsPayload(v: unknown): v is FundsDeposited | FundsWithdrawn {
  return isObject(v) && "amount" in v && typeof v.amount === "number" && isUsd(v);
}

export function isBalanceCalculated(v: unknown): v is BalanceCalculated {
  return (
    isObject(v) &&
    "amount" in v &&
    typeof v.amount === "number" &&
    "delta" in v &&
    typeof v.delta === "number" &&
    "sourceOffset" in v &&
    typeof v.sourceOffset === "number" &&
    isUsd(v)
  );
}

export function isFundsChangedPayload(v: unknown): v is FundsChangedPayload {
  return (
    isObject(v) &&
    "accountId" in v &&
    typeof v.accountId === "string" &&
    "delta" in v &&
    typeof v.delta === "number" &&
    isUsd(v)
  );
}
