import { randomFillSync } from "node:crypto";

const COUNTER_MAX = 0xfff;

let lastTimestamp = -1;
let counter = 0;

/**
 * RFC 9562 UUIDv7. Within one process each result is strictly greater than the previous one,
 * also inside the same millisecond: a 12-bit counter in `rand_a` increments, and on overflow
 * the timestamp is borrowed (advanced by 1 ms).
 */
export function createMonotonicUuidV7(): string {
  const random = randomFillSync(new Uint8Array(10));
  const now = Date.now();

  if (now > lastTimestamp) {
    lastTimestamp = now;
    // Start below the top of the range so the counter keeps headroom inside the millisecond.
    counter = ((random[0] << 8) | random[1]) & 0x7ff;
  } else if (counter < COUNTER_MAX) {
    counter++;
  } else {
    lastTimestamp++;
    counter = 0;
  }

  const bytes = new Uint8Array(16);
  // 48-bit big-endian millisecond timestamp. Math.floor/division avoids 32-bit bitwise overflow.
  let ts = lastTimestamp;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ts % 256;
    ts = Math.floor(ts / 256);
  }
  bytes[6] = 0x70 | (counter >> 8);
  bytes[7] = counter & 0xff;
  bytes[8] = 0x80 | (random[2] & 0x3f);
  bytes.set(random.subarray(3, 10), 9);

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
