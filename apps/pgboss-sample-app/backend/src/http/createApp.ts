import express from "express";
import type { Express, Request, RequestHandler, Response } from "express";
import type pg from "pg";
import type { PgBoss } from "pg-boss";
import { deposit, withdraw } from "../commands/commands.js";
import {
  listAccounts,
  readAttemptRows,
  readEventRows,
  readJob,
  readJobRows,
} from "../db/readRows.js";
import AccountBalanceStreamFactory from "../domain/AccountBalanceStreamFactory.js";
import type { BalanceState } from "../domain/balanceView.js";
import { CALCULATE_BALANCE_QUEUE } from "../domain/FundsQueues.js";
import PgBossFundsStreamFactory from "../domain/PgBossFundsStreamFactory.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import type { Settings, SettingsStore } from "../settings.js";
import type { SampleStorage } from "../storage.js";
import { buildLog, buildTimeline } from "../timeline/buildTimeline.js";
import { stepDetail } from "../timeline/stepDetail.js";
import { errorHandler } from "./errorHandler.js";
import { parseAccountId, parseAmount } from "./validation.js";

export type AppDeps = {
  readonly storage: SampleStorage;
  readonly pool: pg.Pool;
  readonly boss: Pick<PgBoss, "retry">;
  readonly settings: SettingsStore;
};

type AccountParams = { id: string };
type StepParams = { id: string; key: string };

const DEFAULT_LOG_LIMIT = 200;
const MAX_LOG_LIMIT = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Express 4 does not forward rejected promises; route them to the error handler. */
const handle =
  <P = Record<string, never>>(
    fn: (req: Request<P>, res: Response) => Promise<void>,
  ): RequestHandler<P> =>
  (req, res, next) => {
    fn(req, res).catch(next);
  };

/** A JSON body must be an object. `parseAmount` and the settings parser rely on it. */
function bodyObject(body: unknown): object {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ValidationError("request body must be a JSON object");
  }
  return body;
}

function parseLimit(raw: unknown): number {
  if (raw === undefined) return DEFAULT_LOG_LIMIT;
  const limit = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LOG_LIMIT) {
    throw new ValidationError(`limit must be an integer from 1 to ${MAX_LOG_LIMIT}`);
  }
  return limit;
}

function parseSettingsPatch(body: object): Partial<Settings> {
  const patch: Partial<Settings> = {};
  if ("workerDelayMs" in body) {
    if (typeof body.workerDelayMs !== "number") {
      throw new ValidationError("workerDelayMs must be a number");
    }
    patch.workerDelayMs = body.workerDelayMs;
  }
  if ("failNextJob" in body) {
    if (typeof body.failNextJob !== "boolean") {
      throw new ValidationError("failNextJob must be a boolean");
    }
    patch.failNextJob = body.failNextJob;
  }
  return patch;
}

/** The `Balance` view, or `null` before the first `BalanceCalculated`. */
async function readBalanceView(
  storage: SampleStorage,
  accountId: string,
): Promise<BalanceState | null> {
  const stream = await AccountBalanceStreamFactory.get(accountId, storage, storage);
  return stream.storedOffset < 0 ? null : { ...stream.views.Balance };
}

async function readBalance(
  storage: SampleStorage,
  accountId: string,
): Promise<{ balance: BalanceState | null; lagEvents: number }> {
  const [balance, funds] = await Promise.all([
    readBalanceView(storage, accountId),
    PgBossFundsStreamFactory.get(accountId, storage, storage),
  ]);
  const lastSource = balance?.lastSourceOffset ?? -1;
  return { balance, lagEvents: Math.max(0, funds.storedOffset - lastSource) };
}

async function loadTimeline(pool: pg.Pool, accountId: string) {
  const [events, jobs, attempts] = await Promise.all([
    readEventRows(pool, accountId),
    readJobRows(pool, accountId),
    readAttemptRows(pool, accountId),
  ]);
  return { items: buildTimeline(events, jobs, attempts), jobs, attempts };
}

export function createApp({ storage, pool, boss, settings }: AppDeps): Express {
  const app = express();
  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get(
    "/api/accounts",
    handle(async (_req, res) => {
      const accounts = await listAccounts(
        pool,
        async (id) => (await readBalanceView(storage, id))?.amount ?? null,
      );
      res.json({ accounts });
    }),
  );

  app.post(
    "/api/accounts/:id/deposit",
    handle<AccountParams>(async (req, res) => {
      const id = parseAccountId(req.params.id);
      res.json(await deposit(storage, id, parseAmount(bodyObject(req.body))));
    }),
  );

  app.post(
    "/api/accounts/:id/withdraw",
    handle<AccountParams>(async (req, res) => {
      const id = parseAccountId(req.params.id);
      res.json(await withdraw(storage, id, parseAmount(bodyObject(req.body))));
    }),
  );

  app.get(
    "/api/accounts/:id/balance",
    handle<AccountParams>(async (req, res) => {
      res.json(await readBalance(storage, parseAccountId(req.params.id)));
    }),
  );

  app.get(
    "/api/accounts/:id/log",
    handle<AccountParams>(async (req, res) => {
      const id = parseAccountId(req.params.id);
      const limit = parseLimit(req.query.limit);
      const { items, jobs } = await loadTimeline(pool, id);
      res.json({ items: buildLog(items, limit), jobs });
    }),
  );

  app.get(
    "/api/accounts/:id/timeline",
    handle<AccountParams>(async (req, res) => {
      const { items } = await loadTimeline(pool, parseAccountId(req.params.id));
      res.json({ items });
    }),
  );

  app.get(
    "/api/accounts/:id/timeline/:key",
    handle<StepParams>(async (req, res) => {
      const accountId = parseAccountId(req.params.id);
      const { items, jobs, attempts } = await loadTimeline(pool, accountId);
      res.json(await stepDetail(req.params.key, items, { storage, accountId, jobs, attempts }));
    }),
  );

  app.get("/api/settings", (_req, res) => {
    res.json(settings.get());
  });

  app.put(
    "/api/settings",
    handle(async (req, res) => {
      res.json(settings.update(parseSettingsPatch(bodyObject(req.body))));
    }),
  );

  app.post(
    "/api/jobs/:id/retry",
    handle<AccountParams>(async (req, res) => {
      const { id } = req.params;
      if (!UUID.test(id)) throw new ValidationError("job id must be a UUID");
      const job = await readJob(pool, id);
      if (job === null) throw new NotFoundError(`no job ${id}`);
      if (job.state !== "failed") {
        throw new ConflictError(`job ${id} is ${job.state}; only a failed job can be retried`);
      }
      // pg-boss 12.38 types `retry()` as an empty `CommandResponse`; at run time it carries
      // `affected`, the rows moved from `failed` to `retry`.
      const result = await boss.retry(CALCULATE_BALANCE_QUEUE, id);
      const affected =
        "affected" in result && typeof result.affected === "number" ? result.affected : 0;
      if (affected === 0) {
        // The job left `failed` between the read and the retry (e.g. someone else retried it).
        throw new ConflictError(`job ${id} is no longer failed; nothing was retried`);
      }
      res.json({ id, retried: true });
    }),
  );

  app.use(errorHandler);
  return app;
}
