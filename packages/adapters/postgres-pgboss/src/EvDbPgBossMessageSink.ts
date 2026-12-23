import type { Db, JobInsert, PgBoss } from "pg-boss";
import type EvDbMessage from "@eventualize/types/messages/EvDbMessage";
import type {
  EvDbPrismaMessageSink,
  EvDbPrismaTransaction,
} from "@eventualize/relational-storage-adapter/EvDbPrismaMessageSink";
import type { EvDbPgBossQueues } from "./EvDbPgBossQueues.js";
import { createMonotonicUuidV7 } from "./createMonotonicUuidV7.js";
import type { EvDbPgBossJobData } from "./EvDbPgBossJobData.js";
import { EvDbPgBossUnroutedChannelError } from "./EvDbPgBossUnroutedChannelError.js";
import { EvDbPgBossJobNotInsertedError } from "./EvDbPgBossJobNotInsertedError.js";

export interface EvDbPgBossMessageSinkOptions {
  /**
   * Channels that also go to the `outbox` table. A channel that is also a queue gets a
   * pg-boss job and an outbox row. A channel that is not a queue gets only the outbox row.
   */
  outboxChannels?: ReadonlyArray<string>;
  /** Also write every message to the `outbox` table. Default false. */
  alsoWriteOutbox?: boolean;
}

// pg-boss types `values` as unknown[]; this is the only place that may use it.
function toPgBossDb(tx: EvDbPrismaTransaction): Db {
  return {
    executeSql: async (text, values = []) => ({
      rows: await tx.$queryRawUnsafe<Array<{ id: string }>>(text, ...values),
    }),
  };
}

function toJobData(message: EvDbMessage): EvDbPgBossJobData {
  return {
    messageId: message.id,
    streamType: message.streamCursor.streamType,
    streamId: message.streamCursor.streamId,
    offset: message.streamCursor.offset,
    eventType: message.eventType,
    channel: message.channel,
    messageType: message.messageType,
    traceparent: message.traceparent,
    tracestate: message.tracestate,
    capturedAt: message.capturedAt.toISOString(),
    capturedBy: message.capturedBy,
    payload: message.payload ?? {},
  };
}

/**
 * Writes each message as a pg-boss job in the transaction that stores the events.
 * A message goes to the pg-boss queue named like its channel. Messages on `outboxChannels`
 * go to the `outbox` table. A channel in neither list rejects the whole write.
 */
export class EvDbPgBossMessageSink implements EvDbPrismaMessageSink {
  readonly #boss: Pick<PgBoss, "insert">;
  readonly #queues: ReadonlyMap<string, EvDbPgBossQueues<string>>;
  readonly #outboxChannels: ReadonlySet<string>;
  readonly #alsoWriteOutbox: boolean;

  private constructor(
    boss: Pick<PgBoss, "insert">,
    queues: ReadonlyMap<string, EvDbPgBossQueues<string>>,
    options: EvDbPgBossMessageSinkOptions,
  ) {
    this.#boss = boss;
    this.#queues = queues;
    this.#outboxChannels = new Set(options.outboxChannels ?? []);
    this.#alsoWriteOutbox = options.alsoWriteOutbox ?? false;
  }

  public static create(
    boss: Pick<PgBoss, "insert">,
    queues: ReadonlyArray<EvDbPgBossQueues<string>>,
    options: EvDbPgBossMessageSinkOptions = {},
  ): EvDbPgBossMessageSink {
    const byName = new Map<string, EvDbPgBossQueues<string>>();
    for (const map of queues) {
      for (const name of map.names) {
        if (byName.has(name)) {
          throw new Error(`Queue "${name}" is defined in more than one queue map`);
        }
        byName.set(name, map);
      }
    }
    return new EvDbPgBossMessageSink(boss, byName, options);
  }

  public async write(
    tx: EvDbPrismaTransaction,
    messages: ReadonlyArray<EvDbMessage>,
  ): Promise<ReadonlyArray<EvDbMessage>> {
    // Validate all channels first: an unrouted channel must leave nothing written.
    for (const message of messages) {
      if (!this.#queues.has(message.channel) && !this.#outboxChannels.has(message.channel)) {
        throw new EvDbPgBossUnroutedChannelError(message.channel, message.messageType);
      }
    }

    const jobsByQueue = new Map<string, Array<JobInsert<EvDbPgBossJobData>>>();
    const outboxMessages: EvDbMessage[] = [];
    for (const message of messages) {
      const queues = this.#queues.get(message.channel);
      if (queues !== undefined) {
        const job: JobInsert<EvDbPgBossJobData> = {
          id: createMonotonicUuidV7(),
          data: toJobData(message),
        };
        if (queues.orderByOf(message.channel) === "stream") {
          job.singletonKey = `${message.streamCursor.streamType}:${message.streamCursor.streamId}`;
        }
        const jobs = jobsByQueue.get(message.channel);
        if (jobs === undefined) jobsByQueue.set(message.channel, [job]);
        else jobs.push(job);
      }
      if (this.#alsoWriteOutbox || !queues || this.#outboxChannels.has(message.channel)) {
        outboxMessages.push(message);
      }
    }

    const db = toPgBossDb(tx);
    for (const [queue, jobs] of jobsByQueue) {
      const inserted = await this.#boss.insert(queue, jobs, { db, returnId: true });
      const insertedCount = (inserted ?? []).length;
      if (insertedCount !== jobs.length) {
        throw new EvDbPgBossJobNotInsertedError(queue, jobs.length, insertedCount);
      }
    }
    return outboxMessages;
  }
}
