import { StreamFactoryBuilder } from "@eventualize/core/factories/StreamFactoryBuilder";
import type { FundsDeposited, FundsWithdrawn } from "./events.js";
import { depositedMessages, withdrawnMessages } from "./fundsMessages.js";

const PgBossFundsStreamFactory = new StreamFactoryBuilder("funds-stream")
  .withEvent("FundsDeposited")
  .asType<FundsDeposited>()
  .withEvent("FundsWithdrawn")
  .asType<FundsWithdrawn>()
  .withMessages("FundsDeposited", depositedMessages)
  .withMessages("FundsWithdrawn", withdrawnMessages)
  .build();

export default PgBossFundsStreamFactory;

export type PgBossFundsStreamType = typeof PgBossFundsStreamFactory.StreamType;
