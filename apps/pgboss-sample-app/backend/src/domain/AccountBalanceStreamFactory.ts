import { StreamFactoryBuilder } from "@eventualize/core/factories/StreamFactoryBuilder";
import type { BalanceCalculated } from "./events.js";
import { balanceDefault, balanceOnCalculated } from "./balanceView.js";

const AccountBalanceStreamFactory = new StreamFactoryBuilder("account-balance")
  .withEvent("BalanceCalculated")
  .asType<BalanceCalculated>()
  .withView("Balance", balanceDefault, { BalanceCalculated: balanceOnCalculated })
  .build();

export default AccountBalanceStreamFactory;

export type AccountBalanceStreamType = typeof AccountBalanceStreamFactory.StreamType;
