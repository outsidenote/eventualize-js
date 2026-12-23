import {
  decodeAccounts,
  decodeBalance,
  decodeLog,
  decodeSettings,
  decodeStepDetail,
  decodeTimeline,
} from "./decode.js";
import type {
  AccountSummary,
  BalanceResponse,
  LogResponse,
  Settings,
  StepDetail,
  TimelineItem,
} from "./types.js";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function errorMessage(body: unknown, status: number): string {
  return typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "string"
    ? body.error
    : `HTTP ${status}`;
}

/** The one HTTP boundary: the body is `unknown` until `decode` has narrowed it. */
async function request<T>(
  path: string,
  decode: (body: unknown) => T,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(path, { headers: { "content-type": "application/json" }, ...init });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, errorMessage(body, res.status));
  return decode(body);
}

const enc = encodeURIComponent;
const post = (body: object): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const listAccounts = (): Promise<AccountSummary[]> =>
  request("/api/accounts", decodeAccounts);

export const getBalance = (id: string): Promise<BalanceResponse> =>
  request(`/api/accounts/${enc(id)}/balance`, decodeBalance);

export const getLog = (id: string): Promise<LogResponse> =>
  request(`/api/accounts/${enc(id)}/log?limit=200`, decodeLog);

export const getTimeline = (id: string): Promise<TimelineItem[]> =>
  request(`/api/accounts/${enc(id)}/timeline`, decodeTimeline);

export const getStep = (id: string, key: string): Promise<StepDetail> =>
  request(`/api/accounts/${enc(id)}/timeline/${enc(key)}`, decodeStepDetail);

export const deposit = (id: string, amount: number): Promise<void> =>
  request(`/api/accounts/${enc(id)}/deposit`, () => undefined, post({ amount }));

export const withdraw = (id: string, amount: number): Promise<void> =>
  request(`/api/accounts/${enc(id)}/withdraw`, () => undefined, post({ amount }));

export const getSettings = (): Promise<Settings> => request("/api/settings", decodeSettings);

export const putSettings = (patch: Partial<Settings>): Promise<Settings> =>
  request("/api/settings", decodeSettings, { method: "PUT", body: JSON.stringify(patch) });

export const retryJob = (jobId: string): Promise<void> =>
  request(`/api/jobs/${enc(jobId)}/retry`, () => undefined, post({}));
