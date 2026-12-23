import { ValidationError } from "../errors.js";

export const MAX_AMOUNT = 1_000_000_000_000;
const ACCOUNT_ID = /^[a-zA-Z0-9_-]{1,64}$/;

export function parseAccountId(raw: string): string {
  if (!ACCOUNT_ID.test(raw)) {
    throw new ValidationError("account id must be 1-64 chars: letters, digits, '-' or '_'");
  }
  return raw;
}

/** `amount` must be a finite number in (0, 1e12] with at most 2 decimals. */
export function parseAmount(body: object): number {
  const amount = "amount" in body ? body.amount : undefined;
  if (
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > MAX_AMOUNT ||
    Math.round(amount * 100) / 100 !== amount
  ) {
    throw new ValidationError(
      `amount must be a number from 0.01 to ${MAX_AMOUNT} with at most 2 decimals`,
    );
  }
  return amount;
}
