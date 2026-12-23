import { useCallback, useEffect, useRef, useState } from "react";
import { getStep, getTimeline } from "../api/client.js";
import type { StepDetail } from "../api/types.js";
import { formatAmount, isNegative, shortId } from "../format.js";
import { nextCursor } from "../timelineCursor.js";
import type { CursorMove } from "../timelineCursor.js";
import { usePolling } from "../usePolling.js";

type Props = {
  accountId: string;
  hover: number | null;
  onHover: (offset: number | null) => void;
  onError: (message: string) => void;
};

const linkClass = (source: number | null, hover: number | null): string =>
  hover !== null && source === hover ? " linked" : "";

export function TimeTravelPanel({ accountId, hover, onHover, onError }: Props) {
  const fetchTimeline = useCallback(() => getTimeline(accountId), [accountId]);
  const { data: items } = usePolling(fetchTimeline);
  const [cursor, setCursor] = useState<string | null>(null);
  const [detail, setDetail] = useState<StepDetail | null>(null);
  const previousNewest = useRef<string | null>(null);

  const keys = items === null ? null : items.map((i) => i.key);
  // `keys` is a new array every render; its content is the change signal.
  const keysSignature = keys === null ? null : keys.join("|");

  // Follow mode: the cursor tracks the newest item only while it sits on the newest item.
  useEffect(() => {
    if (keys === null) {
      previousNewest.current = null;
      setCursor(null);
      return;
    }
    const newest = keys.length === 0 ? null : keys[keys.length - 1];
    setCursor((current) =>
      current === null || current === previousNewest.current
        ? nextCursor(keys, current, "newest")
        : nextCursor(keys, current, "stay"),
    );
    previousNewest.current = newest;
  }, [keysSignature]);

  useEffect(() => {
    if (cursor === null) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    getStep(accountId, cursor).then(
      (d) => {
        if (!cancelled) setDetail(d);
      },
      (e: Error) => {
        if (!cancelled) onError(e.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [accountId, cursor, onError]);

  if (items === null || keys === null) return <p className="dim">Loading timeline...</p>;
  if (items.length === 0) return <p className="dim">No steps yet.</p>;

  const index = cursor === null ? -1 : keys.indexOf(cursor);
  const move = (m: CursorMove): void => setCursor(nextCursor(keys, cursor, m));
  const fundsSource = detail?.funds?.offset ?? null;
  const balanceSource = detail?.balance?.event.sourceOffset ?? null;

  return (
    <div className="timetravel">
      <div className="row stepper">
        <span>
          step {index + 1} / {items.length}
        </span>
        <button onClick={() => move("prev")} disabled={index <= 0} aria-label="previous step">
          ◀
        </button>
        <button
          onClick={() => move("next")}
          disabled={index >= items.length - 1}
          aria-label="next step"
        >
          ▶
        </button>
        <input
          type="range"
          min={0}
          max={items.length - 1}
          value={Math.max(index, 0)}
          onChange={(e) => move({ index: Number(e.target.value) })}
        />
        <button onClick={() => move("newest")} disabled={index === items.length - 1}>
          newest
        </button>
      </div>
      {detail !== null && (
        <>
          <p className="dim step-label">{detail.item.label}</p>
          <div className="columns">
            <div
              className={`card col${linkClass(fundsSource, hover)}`}
              onMouseEnter={() => onHover(fundsSource)}
              onMouseLeave={() => onHover(null)}
            >
              <h3>Funds</h3>
              {detail.funds === null ? (
                <p className="dim">no events yet</p>
              ) : (
                <>
                  <div>
                    #{detail.funds.offset} {detail.funds.eventType}
                  </div>
                  <div>{formatAmount(detail.funds.payload.amount)}</div>
                  {detail.funds.messages.map((m) => (
                    <div key={`${m.channel}:${m.messageType}`} className="dim">
                      msg {m.messageType} → {m.channel} ({m.payload.delta})
                    </div>
                  ))}
                </>
              )}
            </div>
            <div className="card col">
              <h3>Jobs</h3>
              {detail.jobs.length === 0 && <p className="dim">no jobs yet</p>}
              {detail.jobs.map((j) => (
                <div
                  key={j.id}
                  className={`job-line${linkClass(j.sourceOffset, hover)}`}
                  onMouseEnter={() => onHover(j.sourceOffset)}
                  onMouseLeave={() => onHover(null)}
                >
                  {shortId(j.id)} <span className={`badge jobat-${j.state}`}>{j.state}</span>{" "}
                  <span className="dim">src #{j.sourceOffset}</span>
                </div>
              ))}
            </div>
            <div
              className={`card col${linkClass(balanceSource, hover)}`}
              onMouseEnter={() => onHover(balanceSource)}
              onMouseLeave={() => onHover(null)}
            >
              <h3>Balance</h3>
              {detail.balance === null ? (
                <p className="dim">not calculated yet</p>
              ) : (
                <>
                  <div>#{detail.balance.offset} BalanceCalculated</div>
                  <div className={isNegative(detail.balance.view.amount) ? "neg" : ""}>
                    {formatAmount(detail.balance.view.amount)}
                  </div>
                  <div className="dim">src #{detail.balance.event.sourceOffset}</div>
                </>
              )}
              <div className="lag">lag: {detail.lagEvents}</div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
