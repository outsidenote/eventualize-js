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
  /** Time used for sorting. Equal to `at`, except for a balance event stamped before its source. */
  readonly sortMs: number;
  readonly fundsOffset: number | null;
  readonly balanceOffset: number | null;
  readonly jobId: string | null;
  readonly attempt: number | null;
};

const shortId = (id: string): string => id.slice(0, 8);

function eventLabel(ev: EventRow): string {
  const p = ev.payload;
  if ("sourceOffset" in p) return `${ev.eventType} ${p.amount} (src #${p.sourceOffset})`;
  const sign = ev.eventType === "FundsWithdrawn" ? "-" : "+";
  return `${ev.eventType} ${sign}${p.amount}`;
}

function eventDrafts(events: EventRow[]): Draft[] {
  const fundsTimes = new Map<number, number>();
  for (const ev of events) {
    if (ev.streamType === "funds-stream") fundsTimes.set(ev.offset, ev.storedAt.getTime());
  }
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
      sortMs: sourceMs === undefined ? own : Math.max(own, sourceMs),
      fundsOffset: isFunds ? ev.offset : null,
      balanceOffset: isFunds ? null : ev.offset,
      jobId: null,
      attempt: null,
    };
  });
}

function jobDrafts(jobs: JobRow[]): Draft[] {
  return jobs.map((job): Draft => ({
    key: `job:${job.id}:created`,
    kind: "jobCreated",
    label: `job ${shortId(job.id)} created (src #${job.sourceOffset})`,
    at: job.createdOn,
    sortMs: job.createdOn.getTime(),
    fundsOffset: null,
    balanceOffset: null,
    jobId: job.id,
    attempt: null,
  }));
}

function endedLabel(a: AttemptRow): string {
  const base = `attempt #${a.attempt} ${a.outcome ?? "ended"}`;
  return a.error === null ? base : `${base}: ${a.error}`;
}

function attemptDrafts(attempts: AttemptRow[]): Draft[] {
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
    sortMs: at.getTime(),
    fundsOffset: null,
    balanceOffset: null,
    jobId: a.jobId,
    attempt: a.attempt,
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
  const drafts = [...eventDrafts(events), ...jobDrafts(jobs), ...attemptDrafts(attempts)].sort(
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
    };
  });
}

/** The newest `limit` timeline items, newest first. */
export function buildLog(items: TimelineItem[], limit: number): TimelineItem[] {
  return items.slice(Math.max(0, items.length - limit)).reverse();
}
