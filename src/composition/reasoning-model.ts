import { ChatCompletionsModel, type ModelUsage } from "../adapters/driven/openai-compatible/index.js";
import type { ReasoningModel } from "../application/ports/index.js";
import type { Config } from "./config.js";

/** Builds the ReasoningModel over the configured OpenAI-compatible endpoint. */
export function createReasoningModel(
  config: Config,
  hooks: { readonly onUsage?: (usage: ModelUsage) => void } = {},
): ReasoningModel {
  const { apiKey, baseUrl, name, effort, timeoutMs } = config.model;
  return new ChatCompletionsModel({
    baseUrl,
    model: name,
    timeoutMs,
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...hooks,
  });
}
