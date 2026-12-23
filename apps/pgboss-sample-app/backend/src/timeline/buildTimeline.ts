import type { AttemptRow, EventRow, JobRow, TimelineItem, TimelineKind } from "./types.js";

/** Order of kinds that share the same time. */
const TIE_ORDER: Record<TimelineKind, number> = {
  funds: 0,
  jobCreated: 1,
  attemptStarted: 2,
  balance: 3,
  attemptEnded: 4,
};

const keyCollator = new Intl.Collator("en", { numeric: true });

type Draft = {
  readonly key: string;
  readonly kind: TimelineKind;
  readonly label: string;
  readonly at: Date;
  /**
   * Time used for sorting. Equal to `at`, except when a row is stamped before the row it
   * depends on (clock skew): a balance or job never sorts before its source funds event,
   * and an attempt never sorts before its job.
   */
  readonly sortMs: number;
  readonly fundsOffset: number | null;
  readonly balanceOffset: number | null;
  readonly jobId: string | null;
  readonly attempt: number | null;
  readonly sourceOffset: number | null;
};

const shortId = (id: string): string => id.slice(0, 8);

function eventLabel(ev: EventRow): string {
  const p = ev.payload;
  if ("sourceOffset" in p) return `${ev.eventType} ${p.amount} (src #${p.sourceOffset})`;
  const sign = ev.eventType === "FundsWithdrawn" ? "-" : "+";
  return `${ev.eventType} ${sign}${p.amount}`;
}

/** storedAt (ms) of each funds event, by offset. */
function fundsTimesByOffset(events: EventRow[]): Map<number, number> {
  const fundsTimes = new Map<number, number>();
  for (const ev of events) {
    if (ev.streamType === "funds-stream") fundsTimes.set(ev.offset, ev.storedAt.getTime());
  }
  return fundsTimes;
}

/** `ms`, raised to `floorMs` when that is known and later. */
const notBefore = (ms: number, floorMs: number | undefined): number =>
  floorMs === undefined ? ms : Math.max(ms, floorMs);

function eventDrafts(events: EventRow[], fundsTimes: Map<number, number>): Draft[] {
  return events.map((ev): Draft => {
    const isFunds = ev.streamType === "funds-stream";
    const own = ev.storedAt.getTime();
    // A balance item never sorts before the funds event it was computed from.
    const sourceMs =
      !isFunds && "sourceOffset" in ev.payload
        ? fundsTimes.get(ev.payload.sourceOffset)
        : undefined;
    return {
      key: `${isFunds ? "funds" : "balance"}:${ev.offset}`,
      kind: isFunds ? "funds" : "balance",
      label: eventLabel(ev),
      at: ev.storedAt,
      sortMs: notBefore(own, sourceMs),
      fundsOffset: isFunds ? ev.offset : null,
      balanceOffset: isFunds ? null : ev.offset,
      jobId: null,
      attempt: null,
      sourceOffset: !isFunds && "sourceOffset" in ev.payload ? ev.payload.sourceOffset : null,
    };
  });
}

function jobDrafts(jobs: JobRow[], fundsTimes: Map<number, number>): Draft[] {
  // The job and its funds event are written in one transaction, but pg-boss stamps
  // `created_on` with its own clock, so it can be a few ms earlier than `stored_at`.
  return jobs.map((job): Draft => ({
    key: `job:${job.id}:created`,
    kind: "jobCreated",
    label: `job ${shortId(job.id)} created (src #${job.sourceOffset})`,
    at: job.createdOn,
    sortMs: notBefore(job.createdOn.getTime(), fundsTimes.get(job.sourceOffset)),
    fundsOffset: null,
    balanceOffset: null,
    jobId: job.id,
    attempt: null,
    sourceOffset: job.sourceOffset,
  }));
}

function endedLabel(a: AttemptRow): string {
  const base = `attempt #${a.attempt} ${a.outcome ?? "ended"}`;
  return a.error === null ? base : `${base}: ${a.error}`;
}

function attemptDrafts(
  attempts: AttemptRow[],
  jobSortTimes: Map<string, number>,
  jobSources: Map<string, number>,
): Draft[] {
  const drafts: Draft[] = [];
  const attemptDraft = (
    a: AttemptRow,
    suffix: "started" | "ended",
    at: Date,
    label: string,
  ): Draft => ({
    key: `job:${a.jobId}:${a.attempt}:${suffix}`,
    kind: suffix === "started" ? "attemptStarted" : "attemptEnded",
    label,
    at,
    // An attempt never sorts before its job was created.
    sortMs: notBefore(at.getTime(), jobSortTimes.get(a.jobId)),
    fundsOffset: null,
    balanceOffset: null,
    jobId: a.jobId,
    attempt: a.attempt,
    sourceOffset: jobSources.get(a.jobId) ?? null,
  });
  for (const a of attempts) {
    drafts.push(attemptDraft(a, "started", a.startedAt, `attempt #${a.attempt} started`));
    if (a.endedAt !== null) {
      drafts.push(attemptDraft(a, "ended", a.endedAt, endedLabel(a)));
      continue;
    }
    // An open attempt followed by a later one was cut off when the later one started.
    const next = attempts
      .filter((b) => b.jobId === a.jobId && b.attempt > a.attempt)
      .sort((x, y) => x.attempt - y.attempt)[0];
    if (next !== undefined) {
      drafts.push(attemptDraft(a, "ended", next.startedAt, `attempt #${a.attempt} interrupted`));
    }
  }
  return drafts;
}

/** Merge funds events, balance events, jobs and attempts into one timeline, oldest first. */
export function buildTimeline(
  events: EventRow[],
  jobs: JobRow[],
  attempts: AttemptRow[],
): TimelineItem[] {
  const fundsTimes = fundsTimesByOffset(events);
  const jobItems = jobDrafts(jobs, fundsTimes);
  const jobSortTimes = new Map<string, number>();
  for (const d of jobItems) if (d.jobId !== null) jobSortTimes.set(d.jobId, d.sortMs);
  const jobSources = new Map(jobs.map((j) => [j.id, j.sourceOffset]));
  const drafts = [
    ...eventDrafts(events, fundsTimes),
    ...jobItems,
    ...attemptDrafts(attempts, jobSortTimes, jobSources),
  ].sort(
    (x, y) =>
      x.sortMs - y.sortMs ||
      TIE_ORDER[x.kind] - TIE_ORDER[y.kind] ||
      keyCollator.compare(x.key, y.key),
  );

  let fundsOffset: number | null = null;
  let balanceOffset: number | null = null;
  return drafts.map((d): TimelineItem => {
    if (d.fundsOffset !== null) fundsOffset = Math.max(fundsOffset ?? d.fundsOffset, d.fundsOffset);
    if (d.balanceOffset !== null) {
      balanceOffset = Math.max(balanceOffset ?? d.balanceOffset, d.balanceOffset);
    }
    return {
      key: d.key,
      at: d.at.toISOString(),
      kind: d.kind,
      label: d.label,
      fundsOffset,
      balanceOffset,
      jobId: d.jobId,
      attempt: d.attempt,
      sourceOffset: d.sourceOffset,
    };
  });
}

/** The newest `limit` timeline items, newest first. */
export function buildLog(items: TimelineItem[], limit: number): TimelineItem[] {
  return items.slice(Math.max(0, items.length - limit)).reverse();
}
