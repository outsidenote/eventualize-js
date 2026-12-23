export type FundsDeposited = { readonly amount: number; readonly currency: "USD" };
export type FundsWithdrawn = { readonly amount: number; readonly currency: "USD" };

/** Written by the pg-boss worker to the `account-balance` stream. */
export type BalanceCalculated = {
  readonly amount: number;
  readonly delta: number;
  readonly currency: "USD";
  readonly sourceOffset: number;
};

/** Payload of the `FundsChanged` message (the pg-boss job data payload). */
export type FundsChangedPayload = {
  readonly accountId: string;
  readonly delta: number;
  readonly currency: "USD";
};
