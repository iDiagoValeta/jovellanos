/**
 * The HTTP server as main.ts runs it: use case, daily budget and HTTP adapter wired from the
 * configuration. test/http-e2e.test.ts drives this same function, so every limit the
 * configuration sets is exercised through the real wiring.
 */
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import type { Hono } from "hono";
import { MemoryUsageStore } from "../adapters/driven/memory/index.js";
import { SqliteUsageStore } from "../adapters/driven/sqlite/index.js";
import {
  clientIpResolver,
  createHttpApp,
  type HttpAppOptions,
  localOnly,
} from "../adapters/driving/http/index.js";
import type { Converse } from "../application/converse.js";
import { DailyBudget } from "../application/daily-budget.js";
import type { VerifyClaim } from "../application/verify-claim.js";
import { build, logger, systemClock } from "./build.js";
import { type Config, modelProvider } from "./config.js";

export interface Server {
  readonly app: Hono;
  readonly verify: VerifyClaim;
  readonly converse: Converse;
  readonly budget: DailyBudget;
  /** Closes the databases; call it after the shutdowns and after the HTTP server closed. */
  readonly closeStores: () => void;
}

export interface ServerOptions {
  /** Directory with the built web app (`web/dist`). Omit to serve only the API. */
  readonly webRoot?: string;
  /** Tests only: a smaller short-term rate limit than the production 10 per 10 minutes. */
  readonly rateLimit?: HttpAppOptions["rateLimit"];
  readonly log?: (message: string) => void;
}

/**
 * Creates the database file readable by its owner only, before SQLite opens it: it holds every claim
 * typed into this copy. SQLite gives the -wal and -shm files it creates the same mode.
 */
export function prepareDatabaseFile(path: string): void {
  if (path === ":memory:") return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  // A file made before this rule existed is tightened too.
  chmodSync(path, 0o600);
}

/** Per-client and per-network daily caps; an unset one is off (an infinite limit never refuses). */
export function dailyLimit(config: Config): HttpAppOptions["dailyLimit"] {
  return {
    perClient: config.maxRunsPerIpPerDay ?? Number.POSITIVE_INFINITY,
    perPrefix: config.maxRunsPerPrefixPerDay ?? Number.POSITIVE_INFINITY,
  };
}

export async function createServer(config: Config, options: ServerOptions = {}): Promise<Server> {
  if (config.databasePath) prepareDatabaseFile(config.databasePath);
  // Hourly totals live beside the dictámenes, so the daily caps survive a restart.
  const usage = config.databasePath ? new SqliteUsageStore(config.databasePath) : new MemoryUsageStore();
  const budget = await DailyBudget.open(
    usage,
    systemClock,
    {
      maxRunsPerDay: config.maxRunsPerDay,
      maxUsdPerDay: config.maxUsdPerDay,
      usdPerMillion: config.usdPerMillion,
    },
    logger,
  );
  const { verify, converse, sqlite, sqliteThreads } = build(config, { budget });
  const http = createHttpApp({
    verify,
    converse,
    ...(options.webRoot ? { webRoot: options.webRoot } : {}),
    clientIp: clientIpResolver(config.trustedProxyHops),
    provider: modelProvider(config),
    dailyLimit: dailyLimit(config),
    ...(options.rateLimit ? { rateLimit: options.rateLimit } : {}),
    log: options.log ?? ((m) => logger.error(m)),
  });
  const app = localOnly(http, { allowedHosts: config.allowedHosts });
  return {
    app,
    verify,
    converse,
    budget,
    closeStores: () => {
      sqlite?.close();
      sqliteThreads?.close();
      if (usage instanceof SqliteUsageStore) usage.close();
    },
  };
}
