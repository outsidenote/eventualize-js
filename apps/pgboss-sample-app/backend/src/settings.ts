import { ValidationError } from "./errors.js";

export type Settings = { workerDelayMs: number; failNextJob: boolean };

const MIN_DELAY_MS = 0;
const MAX_DELAY_MS = 5000;

/** Runtime knobs for the balance worker. Held in memory. */
export class SettingsStore {
  private settings: Settings = { workerDelayMs: 1500, failNextJob: false };

  get(): Settings {
    return { ...this.settings };
  }

  update(patch: Partial<Settings>): Settings {
    const { workerDelayMs } = patch;
    if (
      workerDelayMs !== undefined &&
      (!Number.isFinite(workerDelayMs) ||
        workerDelayMs < MIN_DELAY_MS ||
        workerDelayMs > MAX_DELAY_MS)
    ) {
      throw new ValidationError(
        `workerDelayMs must be between ${MIN_DELAY_MS} and ${MAX_DELAY_MS}`,
      );
    }
    this.settings = { ...this.settings, ...patch };
    return this.get();
  }

  /** Returns the fail-next flag and resets it. */
  takeFailNext(): boolean {
    const flag = this.settings.failNextJob;
    this.settings = { ...this.settings, failNextJob: false };
    return flag;
  }
}
