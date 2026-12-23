import type { BalanceCalculated } from "./events.js";

export type BalanceState = {
  readonly amount: number;
  readonly currency: "USD";
  readonly lastSourceOffset: number;
  readonly calculations: number;
};

export const balanceDefault: BalanceState = {
  amount: 0,
  currency: "USD",
  lastSourceOffset: -1,
  calculations: 0,
};

// Pure handler: returns a new state and never changes `state`.
export const balanceOnCalculated = (state: BalanceState, e: BalanceCalculated): BalanceState => ({
  amount: e.amount,
  currency: e.currency,
  lastSourceOffset: e.sourceOffset,
  calculations: state.calculations + 1,
});
