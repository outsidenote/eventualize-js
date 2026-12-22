import type EvDbMessage from "@eventualize/types/messages/EvDbMessage";
import type { Prisma } from "./generated/prisma/client.js";

/** The Prisma client of a running transaction. */
export type EvDbPrismaTransaction = Prisma.TransactionClient;

/**
 * Extension point of `EvDbPrismaStorageAdapter`. The adapter calls `write` inside the
 * same database transaction that stores the events, after the events are inserted.
 * If `write` throws, the transaction rolls back: no events and no outbox rows are stored.
 */
export interface EvDbPrismaMessageSink {
  /**
   * @param tx the transaction that stores the events
   * @param messages the messages of this store, in append order
   * @returns the messages the adapter must also write to the `outbox` table
   */
  write(
    tx: EvDbPrismaTransaction,
    messages: ReadonlyArray<EvDbMessage>,
  ): Promise<ReadonlyArray<EvDbMessage>>;
}
