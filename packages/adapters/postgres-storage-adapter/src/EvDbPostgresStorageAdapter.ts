import type { PrismaClient } from "@eventualize/relational-storage-adapter/EvDbPrismaClient";
import { EvDbPrismaStorageAdapter } from "@eventualize/relational-storage-adapter/EvDbPrismaStorageAdapter";
import type { EvDbPrismaMessageSink } from "@eventualize/relational-storage-adapter/EvDbPrismaMessageSink";

export interface EvDbPostgresStorageAdapterOptions {
  /** Writes messages in the transaction that stores the events. */
  messageSink?: EvDbPrismaMessageSink;
}

/** Storage adapter for PostgreSQL. Optionally writes messages through a sink. */
export class EvDbPostgresStorageAdapter extends EvDbPrismaStorageAdapter {
  private readonly messageSink: EvDbPrismaMessageSink | undefined;

  constructor(prisma: PrismaClient, options: EvDbPostgresStorageAdapterOptions = {}) {
    super(prisma, { kind: "postgres" });
    this.messageSink = options.messageSink;
  }

  protected override getMessageSink(): EvDbPrismaMessageSink | undefined {
    return this.messageSink;
  }
}

export default EvDbPostgresStorageAdapter;
