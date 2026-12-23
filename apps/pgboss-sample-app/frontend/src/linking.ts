import type { JobRow, TimelineItem } from "./api/types.js";

const FUNDS_KEY = /^funds:(\d+)$/;
const SOURCE_LABEL = /\(src #(\d+)\)$/;

/**
 * The funds offset a timeline item belongs to, or `null`. A funds item is its own source,
 * a job item uses its job's `sourceOffset`, a balance item reads it from its label.
 * Items with the same source highlight together on hover.
 */
export function sourceOffsetOf(item: TimelineItem, jobs: readonly JobRow[]): number | null {
  if (item.kind === "funds") {
    const m = FUNDS_KEY.exec(item.key);
    return m === null ? null : Number(m[1]);
  }
  if (item.kind === "balance") {
    const m = SOURCE_LABEL.exec(item.label);
    return m === null ? null : Number(m[1]);
  }
  const job = jobs.find((j) => j.id === item.jobId);
  return job === undefined ? null : job.sourceOffset;
}
