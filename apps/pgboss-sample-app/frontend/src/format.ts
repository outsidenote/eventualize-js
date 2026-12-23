/** Amounts are always USD in this app. */
export function formatAmount(n: number): string {
  return `${n.toFixed(2)} USD`;
}

export function isNegative(n: number): boolean {
  return n < 0;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  const pad = (v: number, w = 2): string => String(v).padStart(w, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}
