import { useEffect, useRef, useState } from "react";
import { getSettings, putSettings } from "../api/client.js";
import type { Settings } from "../api/types.js";
import { usePolling } from "../usePolling.js";

const MAX_DELAY_MS = 5000;

export function SettingsBar({ onError }: { onError: (message: string) => void }) {
  // Polled, because the worker resets the one-shot `failNextJob` on its own.
  const { data: polled, error: pollError } = usePolling(getSettings);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [delay, setDelay] = useState("1500");
  // True while the user edits the delay input (focus until its save ends): polls do not overwrite it.
  const editingDelay = useRef(false);

  useEffect(() => {
    if (polled === null) return;
    setSettings(polled);
    if (!editingDelay.current) setDelay(String(polled.workerDelayMs));
  }, [polled]);

  useEffect(() => {
    if (pollError !== null) onError(pollError);
  }, [pollError, onError]);

  const save = (patch: Partial<Settings>): Promise<void> =>
    putSettings(patch).then(setSettings, (e: Error) => onError(e.message));

  const commitDelay = (): void => {
    const ms = Number(delay);
    if (!Number.isFinite(ms) || ms < 0 || ms > MAX_DELAY_MS) {
      onError(`worker delay must be 0-${MAX_DELAY_MS} ms`);
      if (settings !== null) setDelay(String(settings.workerDelayMs));
      editingDelay.current = false;
      return;
    }
    if (settings === null || ms !== settings.workerDelayMs) {
      void save({ workerDelayMs: ms }).finally(() => {
        editingDelay.current = false;
      });
      return;
    }
    editingDelay.current = false;
  };

  return (
    <div className="row settings">
      <label>
        worker delay
        <input
          type="number"
          min={0}
          max={MAX_DELAY_MS}
          step={100}
          value={delay}
          disabled={settings === null}
          onFocus={() => {
            editingDelay.current = true;
          }}
          onChange={(e) => {
            editingDelay.current = true;
            setDelay(e.target.value);
          }}
          onBlur={commitDelay}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitDelay();
          }}
        />
        ms
      </label>
      <label>
        <input
          type="checkbox"
          checked={settings?.failNextJob ?? false}
          disabled={settings === null}
          onChange={(e) => void save({ failNextJob: e.target.checked })}
        />
        fail next job
      </label>
    </div>
  );
}
