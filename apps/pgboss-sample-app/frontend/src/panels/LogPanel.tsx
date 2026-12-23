import { retryJob } from "../api/client.js";
import type { JobRow, LogResponse, TimelineItem } from "../api/types.js";
import { formatTime } from "../format.js";
import { sourceOffsetOf } from "../linking.js";

type Props = {
  log: LogResponse | null;
  hover: number | null;
  onHover: (offset: number | null) => void;
  onError: (message: string) => void;
};

export function itemClass(item: TimelineItem): string {
  return `log-item kind-${item.kind}`;
}

export function LogPanel({ log, hover, onHover, onError }: Props) {
  if (log === null) return <p className="dim">Loading log...</p>;
  if (log.items.length === 0) return <p className="dim">No activity yet. Deposit something.</p>;
  const jobOf = (item: TimelineItem): JobRow | undefined =>
    log.jobs.find((j) => j.id === item.jobId);

  return (
    <ul className="log">
      {log.items.map((item) => {
        const source = sourceOffsetOf(item, log.jobs);
        const job = jobOf(item);
        const linked = hover !== null && source === hover;
        return (
          <li
            key={item.key}
            className={`${itemClass(item)}${linked ? " linked" : ""}`}
            onMouseEnter={() => onHover(source)}
            onMouseLeave={() => onHover(null)}
          >
            <span className="time">{formatTime(item.at)}</span>
            <span className="label">{item.label}</span>
            {item.kind === "jobCreated" && job !== undefined && (
              <span className={`badge job-${job.state}`}>{job.state}</span>
            )}
            {item.kind === "jobCreated" && job?.state === "failed" && (
              <>
                <span className="badge stuck">stuck</span>
                <button
                  className="danger"
                  onClick={() => retryJob(job.id).catch((e: Error) => onError(e.message))}
                >
                  Retry
                </button>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
