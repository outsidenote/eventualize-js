export type AttemptOutcome = "succeeded" | "failed" | "skipped";

/** Records each worker attempt so the UI can show it. */
export interface AttemptRecorder {
  start(a: {
    jobId: string;
    attempt: number;
    accountId: string;
    sourceOffset: number;
  }): Promise<void>;
  end(jobId: string, attempt: number, outcome: AttemptOutcome, error?: string): Promise<void>;
}
