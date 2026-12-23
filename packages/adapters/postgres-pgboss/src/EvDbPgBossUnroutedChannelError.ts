/** A message has a channel that is neither a pg-boss queue nor an outbox channel. */
export class EvDbPgBossUnroutedChannelError extends Error {
  public constructor(
    public readonly channel: string,
    public readonly messageType: string,
  ) {
    super(
      `No pg-boss queue or outbox channel for channel "${channel}" (message type "${messageType}")`,
    );
    this.name = "EvDbPgBossUnroutedChannelError";
  }
}
