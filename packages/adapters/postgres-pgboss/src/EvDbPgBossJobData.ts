import type { IEvDbPayloadData } from "@eventualize/types/events/IEvDbPayloadData";

/** The `data` of every pg-boss job the sink inserts. One job per message. */
export type EvDbPgBossJobData<TType extends string = string, TPayload = IEvDbPayloadData> = {
  messageId: string;
  streamType: string;
  streamId: string;
  offset: number;
  eventType: string;
  channel: string;
  messageType: TType;
  traceparent?: string;
  tracestate?: string;
  /** ISO 8601 */
  capturedAt: string;
  capturedBy: string;
  payload: TPayload;
};
