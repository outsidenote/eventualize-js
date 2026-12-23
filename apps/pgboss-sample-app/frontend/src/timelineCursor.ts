export type CursorMove = "stay" | "prev" | "next" | "newest" | { index: number };

/**
 * Pure cursor math for the shared timeline. `keys` are oldest first.
 * `stay` keeps `current` while it is still in `keys`. A missing or unknown `current`
 * falls back to the newest key. `prev` and `next` stop at the ends.
 */
export function nextCursor(
  keys: string[],
  current: string | null,
  move: CursorMove,
): string | null {
  if (keys.length === 0) return null;
  const last = keys.length - 1;
  const at = (i: number): string => keys[Math.min(last, Math.max(0, i))];
  if (move === "newest") return at(last);
  if (typeof move === "object") return at(move.index);
  const index = current === null ? -1 : keys.indexOf(current);
  if (index < 0) return at(last);
  if (move === "prev") return at(index - 1);
  if (move === "next") return at(index + 1);
  return at(index);
}
