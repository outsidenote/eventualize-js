import PgBossFundsStreamFactory from "../domain/PgBossFundsStreamFactory.js";
import type { SampleStorage } from "../storage.js";

export type CommandResult = { readonly offset: number };

/** Appends FundsDeposited. The matching pg-boss job is written inside `store()`. */
export async function deposit(
  storage: SampleStorage,
  accountId: string,
  amount: number,
): Promise<CommandResult> {
  const stream = await PgBossFundsStreamFactory.get(accountId, storage, storage);
  await stream.appendEventFundsDeposited({ amount, currency: "USD" });
  await stream.store();
  return { offset: stream.storedOffset };
}

/** Appends FundsWithdrawn. It never checks the balance: the balance is eventually consistent. */
export async function withdraw(
  storage: SampleStorage,
  accountId: string,
  amount: number,
): Promise<CommandResult> {
  const stream = await PgBossFundsStreamFactory.get(accountId, storage, storage);
  await stream.appendEventFundsWithdrawn({ amount, currency: "USD" });
  await stream.store();
  return { offset: stream.storedOffset };
}
