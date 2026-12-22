/** pg-boss inserted fewer jobs than the sink sent, for example because a job id already exists. */
export class EvDbPgBossJobNotInsertedError extends Error {
  public constructor(
    public readonly queue: string,
    public readonly expected: number,
    public readonly inserted: number,
  ) {
    super(`pg-boss inserted ${inserted} of ${expected} jobs into queue "${queue}"`);
    this.name = "EvDbPgBossJobNotInsertedError";
  }
}
