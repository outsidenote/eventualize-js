import type EvDbMessage from "@eventualize/types/messages/EvDbMessage";
import type IEvDbEventMetadata from "@eventualize/types/events/IEvDbEventMetadata";
import type { FundsDeposited } from "../events/FundsDeposited.js";
import type { FundsWithdrawn } from "../events/FundsWithdrawn.js";
import {
  LeaderboardQueues,
  LEADERBOARD_QUEUE,
} from "#BusinessCapabilities/Funds/slices/AccountLeaderboard/pgboss/LeaderboardQueues.js";

export const depositedMessages = (
  payload: Readonly<FundsDeposited>,
  views: Readonly<{ balance: number }>,
  metadata: IEvDbEventMetadata,
): EvDbMessage[] => [
  LeaderboardQueues.createFromMetadata(
    metadata,
    "FundsChanged",
    {
      accountId: payload.accountId,
      currentBalance: views.balance,
      delta: payload.amount,
      currency: payload.currency,
      transactionId: String(metadata.streamCursor.offset),
    },
    LEADERBOARD_QUEUE,
  ),
];

export const withdrawnMessages = (
  payload: Readonly<FundsWithdrawn>,
  views: Readonly<{ balance: number }>,
  metadata: IEvDbEventMetadata,
): EvDbMessage[] => [
  LeaderboardQueues.createFromMetadata(
    metadata,
    "FundsChanged",
    {
      accountId: payload.accountId,
      currentBalance: views.balance,
      delta: -payload.amount,
      currency: payload.currency,
      transactionId: String(metadata.streamCursor.offset),
    },
    LEADERBOARD_QUEUE,
  ),
];
