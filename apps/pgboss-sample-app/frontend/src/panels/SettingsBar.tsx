import { useEffect, useState } from "react";
import { getSettings, putSettings } from "../api/client.js";
import type { Settings } from "../api/types.js";

const MAX_DELAY_MS = 5000;

export function SettingsBar({ onError }: { onError: (message: string) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [delay, setDelay] = useState("1500");

  useEffect(() => {
    getSettings().then(
      (s) => {
        setSettings(s);
        setDelay(String(s.workerDelayMs));
      },
      (e: Error) => onError(e.message),
    );
  }, [onError]);

  const save = (patch: Partial<Settings>): void => {
    putSettings(patch).then(setSettings, (e: Error) => onError(e.message));
  };

  const commitDelay = (): void => {
    const ms = Number(delay);
    if (!Number.isFinite(ms) || ms < 0 || ms > MAX_DELAY_MS) {
      onError(`worker delay must be 0-${MAX_DELAY_MS} ms`);
      if (settings !== null) setDelay(String(settings.workerDelayMs));
      return;
    }
    if (settings === null || ms !== settings.workerDelayMs) save({ workerDelayMs: ms });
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
          onChange={(e) => setDelay(e.target.value)}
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
          onChange={(e) => save({ failNextJob: e.target.checked })}
        />
        fail next job
      </label>
    </div>
  );
}
