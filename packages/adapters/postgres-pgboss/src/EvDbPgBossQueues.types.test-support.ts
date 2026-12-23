import type IEvDbEventMetadata from "@eventualize/types/events/IEvDbEventMetadata";
import { EvDbPgBossQueues } from "./EvDbPgBossQueues.js";

declare const m: IEvDbEventMetadata;

const queues = EvDbPgBossQueues.define({ funds: { policy: "key_strict_fifo" } });

queues.createFromMetadata(m, "X", {}, "funds");

// @ts-expect-error "fundz" is not a defined queue name
queues.createFromMetadata(m, "X", {}, "fundz");

// @ts-expect-error singleton queues cannot order by stream
EvDbPgBossQueues.define({ q: { policy: "singleton", orderBy: "stream" } });

// @ts-expect-error key_strict_fifo queues cannot opt out of stream ordering
EvDbPgBossQueues.define({ q: { policy: "key_strict_fifo", orderBy: "none" } });

// Method syntax keeps a narrow map assignable to the wide type (no casts).
export const wide: ReadonlyArray<EvDbPgBossQueues<string>> = [queues];
