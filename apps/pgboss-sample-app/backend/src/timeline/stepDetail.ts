import AccountBalanceStreamFactory from "../domain/AccountBalanceStreamFactory.js";
import type { BalanceState } from "../domain/balanceView.js";
import type {
  BalanceCalculated,
  FundsChangedPayload,
  FundsDeposited,
  FundsWithdrawn,
} from "../domain/events.js";
import PgBossFundsStreamFactory from "../domain/PgBossFundsStreamFactory.js";
import { isBalanceCalculated, isFundsChangedPayload, isFundsPayload } from "../db/parse.js";
import { NotFoundError } from "../errors.js";
import type { SampleStorage } from "../storage.js";
import { jobStateAt } from "./jobStateAt.js";
import type { AttemptRow, JobRow, JobStateAt, TimelineItem } from "./types.js";

export type StepDetail = {
  item: TimelineItem;
  funds: {
    offset: number;
    eventType: string;
    payload: FundsDeposited | FundsWithdrawn;
    messages: { channel: string; messageType: string; payload: FundsChangedPayload }[];
  } | null;
  balance: { offset: number; event: BalanceCalculated; view: BalanceState } | null;
  jobs: { id: string; sourceOffset: number; state: JobStateAt }[];
  /** Funds events not yet reflected in the balance at this step. */
  lagEvents: number;
};

export type StepDetailDeps = {
  storage: SampleStorage;
  accountId: string;
  jobs: JobRow[];
  attempts: AttemptRow[];
};

async function fundsCard(
  deps: StepDetailDeps,
  offset: number,
): Promise<NonNullable<StepDetail["funds"]>> {
  const stream = await PgBossFundsStreamFactory.goToOffset(deps.accountId, offset, deps.storage);
  const { payload, eventType } = stream.event;
  if (!isFundsPayload(payload)) throw new Error(`funds #${offset}: unexpected payload`);
  const messages = stream.messages.map((m) => {
    if (!isFundsChangedPayload(m.payload)) {
      throw new Error(`funds #${offset}: unexpected message payload`);
    }
    return { channel: m.channel, messageType: m.messageType, payload: m.payload };
  });
  return { offset, eventType, payload, messages };
}

async function balanceCard(
  deps: StepDetailDeps,
  offset: number,
): Promise<NonNullable<StepDetail["balance"]>> {
  const stream = await AccountBalanceStreamFactory.goToOffset(
    deps.accountId,
    offset,
    deps.storage,
    deps.storage,
  );
  const event = stream.event.payload;
  if (!isBalanceCalculated(event)) throw new Error(`balance #${offset}: unexpected payload`);
  return { offset, event, view: { ...stream.views.Balance } };
}

/**
 * The state at one timeline step. Job states are taken as of the latest `at` up to this
 * step, because a balance item can sort later than its own `at` (clock skew).
 */
export async function stepDetail(
  key: string,
  items: TimelineItem[],
  deps: StepDetailDeps,
): Promise<StepDetail> {
  const index = items.findIndex((i) => i.key === key);
  if (index < 0) throw new NotFoundError(`no timeline step "${key}"`);
  const item = items[index];
  const asOfMs = items
    .slice(0, index + 1)
    .reduce((max, i) => Math.max(max, new Date(i.at).getTime()), -Infinity);
  const asOf = new Date(asOfMs);

  const [funds, balance] = await Promise.all([
    item.fundsOffset === null ? null : fundsCard(deps, item.fundsOffset),
    item.balanceOffset === null ? null : balanceCard(deps, item.balanceOffset),
  ]);

  const jobs = deps.jobs.flatMap((job) => {
    const state = jobStateAt(job, deps.attempts, asOf);
    return state === null ? [] : [{ id: job.id, sourceOffset: job.sourceOffset, state }];
  });

  const lastFunds = item.fundsOffset ?? -1;
  const lastSource = balance?.view.lastSourceOffset ?? -1;
  return { item, funds, balance, jobs, lagEvents: Math.max(0, lastFunds - lastSource) };
}
