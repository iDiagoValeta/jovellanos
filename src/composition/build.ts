/** Builds the use case from the configuration: the only place that instantiates adapters. */

import { IneApiLedger } from "../adapters/driven/ine-api/index.js";
import { IneMcpToolboxFactory } from "../adapters/driven/ine-mcp/index.js";
import {
  MemoryDictamenRepository,
  MemoryThreadRepository,
  OfflineDemoLedger,
  OfflineDemoModel,
  OfflineDemoToolboxFactory,
} from "../adapters/driven/memory/index.js";
import type { ModelUsage } from "../adapters/driven/openai-compatible/index.js";
import { SqliteDictamenRepository, SqliteThreadRepository } from "../adapters/driven/sqlite/index.js";
import { Converse } from "../application/converse.js";
import type { DailyBudget } from "../application/daily-budget.js";
import type {
  Clock,
  DictamenRepository,
  IdGenerator,
  Logger,
  ReasoningModel,
  ThreadRepository,
} from "../application/ports/index.js";
import { VerifyClaim } from "../application/verify-claim.js";
import type { Config } from "./config.js";
import { createReasoningModel } from "./reasoning-model.js";

export const systemClock: Clock = { now: () => new Date() };
/** 128 random bits as 32 hex characters: dictamen ids cannot be guessed. Older 12-character ids stay valid. */
export const randomIds: IdGenerator = {
  next: () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex"),
};

export const logger: Logger = {
  error: (message, detail) =>
    console.error(message, detail instanceof Error ? detail.message : (detail ?? "")),
};

export interface BuildHooks {
  /** Receives the token usage of every model request (the evaluation harness sums it). */
  readonly onUsage?: (usage: ModelUsage) => void;
  /** Lets the evaluation harness record the conversation (never used by the server). */
  readonly wrapModel?: (model: ReasoningModel) => ReasoningModel;
  /** Daily caps on verifications and spend (the server passes one; the evaluation does not). */
  readonly budget?: DailyBudget;
}

const wrap = (model: ReasoningModel, wrapper?: (m: ReasoningModel) => ReasoningModel): ReasoningModel =>
  wrapper ? wrapper(model) : model;

export function build(config: Config, hooks: BuildHooks = {}) {
  // Kept as its own variable: only composition needs to close it.
  const sqlite = config.databasePath ? new SqliteDictamenRepository(config.databasePath) : undefined;
  const repository: DictamenRepository = sqlite ?? new MemoryDictamenRepository();
  // Threads live beside the dictámenes (same file, own connection).
  const sqliteThreads = config.databasePath ? new SqliteThreadRepository(config.databasePath) : undefined;
  const threads: ThreadRepository = sqliteThreads ?? new MemoryThreadRepository();
  const common = {
    repository,
    clock: systemClock,
    maxSteps: config.maxAgentSteps,
    maxTokensPerRun: config.maxTokensPerRun,
    timeoutMs: config.runTimeoutMs,
    logger,
    ...(hooks.budget ? { budget: hooks.budget } : {}),
  };
  const model = config.offline
    ? new OfflineDemoModel(400)
    : wrap(createReasoningModel(config, hooks), hooks.wrapModel);
  const verify = config.offline
    ? new VerifyClaim({
        ...common,
        model,
        toolboxes: new OfflineDemoToolboxFactory(400),
        ledger: new OfflineDemoLedger(),
        ids: randomIds,
      })
    : new VerifyClaim({
        ...common,
        model,
        toolboxes: new IneMcpToolboxFactory({ command: config.ineMcpCommand }),
        ledger: new IneApiLedger({ baseUrl: config.ineApiBaseUrl }),
        ids: randomIds,
      });
  // Follow-ups of a thread: the same model, and the verifications above for verify turns.
  const converse = new Converse({
    model,
    verify,
    threads,
    clock: systemClock,
    ids: randomIds,
    logger,
    ...(hooks.budget ? { budget: hooks.budget } : {}),
  });
  return { verify, converse, sqlite, sqliteThreads };
}
