import type EvDbMessage from "@eventualize/types/messages/EvDbMessage";
import type IEvDbEventMetadata from "@eventualize/types/events/IEvDbEventMetadata";
import type { FundsDeposited, FundsWithdrawn } from "./events.js";
import { CALCULATE_BALANCE_QUEUE, FundsQueues } from "./FundsQueues.js";

const fundsChanged = (
  metadata: IEvDbEventMetadata,
  delta: number,
  currency: "USD",
): EvDbMessage[] => [
  FundsQueues.createFromMetadata(
    metadata,
    "FundsChanged",
    { accountId: metadata.streamCursor.streamId, delta, currency },
    CALCULATE_BALANCE_QUEUE,
  ),
];

export const depositedMessages = (
  payload: Readonly<FundsDeposited>,
  _views: Readonly<Record<string, never>>,
  metadata: IEvDbEventMetadata,
): EvDbMessage[] => fundsChanged(metadata, payload.amount, payload.currency);

export const withdrawnMessages = (
  payload: Readonly<FundsWithdrawn>,
  _views: Readonly<Record<string, never>>,
  metadata: IEvDbEventMetadata,
): EvDbMessage[] => fundsChanged(metadata, -payload.amount, payload.currency);
