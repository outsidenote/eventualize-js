import { StreamFactoryBuilder } from "@eventualize/core/factories/StreamFactoryBuilder";
import EvDbMessage from "@eventualize/types/messages/EvDbMessage";
import type { Amount, Sequence } from "./PgBossTestEvents.test-support.js";
import { PgBossNeverCreatedQueues, PgBossTestQueues } from "./PgBossTestQueues.test-support.js";

const PgBossTestStreamFactory = new StreamFactoryBuilder("PgBossTestStream")
  .withEvent("Funded")
  .asType<Amount>()
  .withEvent("Missing")
  .asType<Amount>()
  .withEvent("Unrouted")
  .asType<Amount>()
  .withEvent("Ordered")
  .asType<Sequence>()
  .withEvent("OutboxOnly")
  .asType<Amount>()
  .withEvent("Short")
  .asType<Amount>()
  .withMessages("Funded", (payload, _views, metadata) => [
    PgBossTestQueues.createFromMetadata(metadata, "Funded", { amount: payload.amount }, "it-funds"),
  ])
  .withMessages("Missing", (payload, _views, metadata) => [
    PgBossNeverCreatedQueues.createFromMetadata(
      metadata,
      "Missing",
      { amount: payload.amount },
      "it-missing",
    ),
  ])
  .withMessages("Unrouted", (payload, _views, metadata) => [
    EvDbMessage.createFromMetadata(metadata, "Unrouted", { amount: payload.amount }, "it-unrouted"),
  ])
  .withMessages("Ordered", (payload, _views, metadata) => [
    PgBossTestQueues.createFromMetadata(metadata, "Ordered", { seq: payload.seq }, "it-order"),
  ])
  .withMessages("OutboxOnly", (payload, _views, metadata) => [
    EvDbMessage.createFromMetadata(
      metadata,
      "OutboxOnly",
      { amount: payload.amount },
      "it-outbox-only",
    ),
  ])
  .withMessages("Short", (payload, _views, metadata) => [
    PgBossTestQueues.createFromMetadata(metadata, "Short", { amount: payload.amount }, "it-short"),
  ])
  .build();

export default PgBossTestStreamFactory;

export type PgBossTestStreamType = typeof PgBossTestStreamFactory.StreamType;
