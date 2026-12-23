import type { PgBoss, Queue } from "pg-boss";
import EvDbMessage from "@eventualize/types/messages/EvDbMessage";
import type IEvDbEventMetadata from "@eventualize/types/events/IEvDbEventMetadata";
import type { IEvDbPayloadData } from "@eventualize/types/events/IEvDbPayloadData";

export type EvDbPgBossOrderBy = "stream" | "none";

/**
 * pg-boss queue options plus `orderBy`: whether jobs of one stream are sent with the stream
 * address as ordering key. `orderBy` is not a pg-boss option and is never passed to pg-boss.
 * The default is "stream" for `key_strict_fifo` and `standard`, otherwise "none".
 */
export type EvDbPgBossQueueConfig = Omit<Queue, "name" | "policy"> &
  (
    | { policy: "key_strict_fifo"; orderBy?: "stream" }
    | { policy?: "standard"; orderBy?: "stream" | "none" }
    | { policy: "short" | "singleton" | "stately" | "exclusive"; orderBy?: "none" }
  );

/** A typed set of pg-boss queues. Create one with `EvDbPgBossQueues.define`. */
export class EvDbPgBossQueues<TName extends string> {
  readonly #configs: Readonly<Record<string, EvDbPgBossQueueConfig>>;
  public readonly names: ReadonlyArray<TName>;

  private constructor(
    configs: Readonly<Record<string, EvDbPgBossQueueConfig>>,
    names: ReadonlyArray<TName>,
  ) {
    this.#configs = configs;
    this.names = names;
  }

  public static define<const TMap extends Record<string, EvDbPgBossQueueConfig>>(
    map: TMap,
  ): EvDbPgBossQueues<Extract<keyof TMap, string>> {
    const names: Array<Extract<keyof TMap, string>> = [];
    for (const name in map) names.push(name);
    return new EvDbPgBossQueues(map, names);
  }

  // Method syntax (not arrow properties) keeps EvDbPgBossQueues<"a"> assignable to EvDbPgBossQueues<string>.
  public createFromMetadata(
    metadata: IEvDbEventMetadata,
    messageType: string,
    payload: IEvDbPayloadData,
    queue: TName,
  ): EvDbMessage {
    return EvDbMessage.createFromMetadata(metadata, messageType, payload, queue);
  }

  public orderByOf(queue: TName): EvDbPgBossOrderBy {
    const config = this.#configs[queue];
    if (config === undefined) {
      throw new Error(`Unknown pg-boss queue "${queue}"`);
    }
    if (config.orderBy !== undefined) return config.orderBy;
    return config.policy === undefined ||
      config.policy === "standard" ||
      config.policy === "key_strict_fifo"
      ? "stream"
      : "none";
  }

  /** Creates the queues that do not exist yet. Existing queues are left unchanged. */
  public async ensure(boss: Pick<PgBoss, "getQueue" | "createQueue">): Promise<void> {
    for (const name of this.names) {
      if ((await boss.getQueue(name)) !== null) continue;
      const { orderBy: _orderBy, ...queueOptions } = this.#configs[name];
      await boss.createQueue(name, queueOptions);
    }
  }
}
