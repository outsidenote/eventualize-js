import type { TimelineItem } from "./api/types.js";

const FUNDS_KEY = /^funds:(\d+)$/;

/**
 * The funds offset a timeline item belongs to, or `null`. A funds item is its own source;
 * every other item carries its `sourceOffset`. Items with the same source highlight
 * together on hover.
 */
export function sourceOffsetOf(item: TimelineItem): number | null {
  if (item.kind === "funds") {
    const m = FUNDS_KEY.exec(item.key);
    return m === null ? null : Number(m[1]);
  }
  return item.sourceOffset;
}
