/**
 * ReasoningModel over the OpenAI-compatible Chat Completions API, with plain `fetch`: DeepSeek (the
 * default), any compatible provider, or a local server (Ollama, LM Studio, llama.cpp's server).
 *
 * Measured against DeepSeek's live API (2026-11-28, deepseek-flash):
 * - `reasoning_effort` ("low" | "high" | "max") is a top-level field; an unknown value is a 422.
 * - The model answers with `reasoning_content`. Sending it back on assistant messages is NOT
 *   required (the request is accepted with or without it, at every effort level), but it keeps the
 *   chain of thought across tool rounds, so it is sent back when the application kept it.
 * - The INE MCP tool schemas with `$ref`/`$defs` are understood as they are: no flattening needed.
 * - `response_format: json_object` works; the prompt must mention JSON (the draft prompt does).
 * Measured against Ollama 0.40 (2026-11-28): tools and `json_object` work, `reasoning_effort` is
 * ignored by a model that does not think, cached input is `prompt_tokens_details.cached_tokens`.
 */

import type {
  ChatMessage,
  ModelTurn,
  ReasoningModel,
  ToolCall,
  ToolSpec,
} from "../../../application/ports/index.js";

/** Values of `reasoning_effort` the configuration accepts; which ones a server takes is up to it. */
export const REASONING_EFFORTS = ["minimal", "low", "medium", "high", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** Token usage of one completed request, as the server reports it. */
export interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Input tokens served from the provider's prompt cache (billed at a lower rate). */
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
}

export interface ChatCompletionsOptions {
  /** Sent as a Bearer token; omit for a server that needs none (a local one). */
  readonly apiKey?: string;
  /** For example "https://api.deepseek.com/v1" or "http://localhost:11434/v1" (no trailing slash needed). */
  readonly baseUrl: string;
  readonly model: string;
  /** Sent as `reasoning_effort` when set. On DeepSeek's held-out set "high" showed no gain over "low". */
  readonly effort?: ReasoningEffort;
  /** Per attempt, ms. Default 60 000. */
  readonly timeoutMs?: number;
  /** Retries after the first attempt on 429, 5xx and network failures. Default 3. */
  readonly maxRetries?: number;
  /** First backoff delay, ms; doubles on every retry (plus jitter). Default 1000. */
  readonly retryDelayMs?: number;
  readonly fetch?: typeof fetch;
  /** Called once per successful request, for accounting. */
  readonly onUsage?: (usage: ModelUsage) => void;
}

/** The request failed in a way the caller should not retry blindly. Never carries the API key. */
export class ModelEndpointError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ModelEndpointError";
  }
}

const MAX_BACKOFF_MS = 30_000;
const isRetryable = (status: number): boolean => status === 429 || status >= 500;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function toWireMessage(m: ChatMessage): Json {
  switch (m.role) {
    case "system":
    case "user":
      return { role: m.role, content: m.content };
    case "tool":
      return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    case "assistant":
      return {
        role: "assistant",
        content: m.content,
        ...(m.reasoning ? { reasoning_content: m.reasoning } : {}),
        ...(m.toolCalls && m.toolCalls.length > 0
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: "function",
                function: { name: c.name, arguments: c.arguments },
              })),
            }
          : {}),
      };
  }
}

const toWireTool = (t: ToolSpec): Json => ({
  type: "function",
  function: { name: t.name, description: t.description, parameters: t.parameters },
});

function parseToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ToolCall[] = [];
  for (const [i, c] of raw.entries()) {
    if (!isObj(c) || !isObj(c.function) || typeof c.function.name !== "string") continue;
    calls.push({
      id: typeof c.id === "string" && c.id !== "" ? c.id : `call_${i}`,
      name: c.function.name,
      arguments: typeof c.function.arguments === "string" ? c.function.arguments : "{}",
    });
  }
  return calls;
}

export class ChatCompletionsModel implements ReasoningModel {
  readonly name: string;
  private readonly endpoint: string;

  constructor(private readonly options: ChatCompletionsOptions) {
    this.name = options.model;
    this.endpoint = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  }

  async complete(request: {
    readonly messages: readonly ChatMessage[];
    readonly tools?: readonly ToolSpec[];
    readonly json?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<ModelTurn> {
    const { messages, tools, json, signal } = request;
    const body = JSON.stringify({
      model: this.options.model,
      messages: messages.map(toWireMessage),
      ...(this.options.effort ? { reasoning_effort: this.options.effort } : {}),
      // A JSON turn offers no tools: the answer is the draft itself.
      ...(json ? { response_format: { type: "json_object" } } : {}),
      ...(!json && tools && tools.length > 0 ? { tools: tools.map(toWireTool) } : {}),
    });
    const payload = await this.send(body, signal);
    return this.parse(payload);
  }

  private async send(body: string, signal?: AbortSignal): Promise<unknown> {
    const doFetch = this.options.fetch ?? fetch;
    const maxRetries = this.options.maxRetries ?? 3;
    const baseDelay = this.options.retryDelayMs ?? 1000;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 60_000);
      let res: Response | undefined;
      let failure: ModelEndpointError | undefined;
      let retryAfterMs: number | undefined;
      try {
        res = await doFetch(this.endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
          },
          body,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (e) {
        // A caller abort is final; a timeout or a network failure is worth another attempt.
        signal?.throwIfAborted();
        failure = new ModelEndpointError(
          timeout.aborted
            ? "Model request timed out"
            : `Model request failed: ${this.redact(e instanceof Error ? e.message : String(e))}`,
        );
      }
      if (res) {
        if (res.ok) {
          try {
            return await res.json();
          } catch {
            failure = new ModelEndpointError(
              "The model endpoint returned a body that is not JSON",
              res.status,
            );
          }
        } else {
          const detail = this.redact((await res.text().catch(() => "")).slice(0, 300));
          failure = new ModelEndpointError(
            `The model endpoint answered ${res.status}: ${detail}`,
            res.status,
          );
          if (!isRetryable(res.status)) throw failure;
          retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
        }
      }
      if (attempt >= maxRetries || failure === undefined) throw failure;
      const backoff = Math.min(MAX_BACKOFF_MS, baseDelay * 2 ** attempt) * (0.5 + Math.random() / 2);
      await sleep(Math.min(MAX_BACKOFF_MS, retryAfterMs ?? backoff), signal);
    }
  }

  /** Defence in depth: a server or proxy that echoes the Authorization header must not leak the key. */
  private redact(text: string): string {
    const key = this.options.apiKey;
    return key ? text.replaceAll(key, "[redacted]") : text;
  }

  private parse(payload: unknown): ModelTurn {
    const choice = isObj(payload) && Array.isArray(payload.choices) ? payload.choices[0] : undefined;
    const message = isObj(choice) && isObj(choice.message) ? choice.message : undefined;
    if (!message) throw new ModelEndpointError("The model answer has no message");

    const usage = isObj(payload) && isObj(payload.usage) ? payload.usage : {};
    const details = isObj(usage.completion_tokens_details) ? usage.completion_tokens_details : {};
    const promptDetails = isObj(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
    const accounted: ModelUsage = {
      inputTokens: num(usage.prompt_tokens),
      outputTokens: num(usage.completion_tokens),
      // DeepSeek's own field, else the OpenAI one (Ollama and others).
      cachedInputTokens: num(usage.prompt_cache_hit_tokens ?? promptDetails.cached_tokens),
      reasoningTokens: num(details.reasoning_tokens),
    };
    try {
      this.options.onUsage?.(accounted);
    } catch {
      // Accounting must never fail a completed request.
    }

    const reasoning = typeof message.reasoning_content === "string" ? message.reasoning_content : "";
    return {
      content: typeof message.content === "string" ? message.content : "",
      toolCalls: parseToolCalls(message.tool_calls),
      ...(reasoning ? { reasoning } : {}),
      usage: {
        inputTokens: accounted.inputTokens,
        outputTokens: accounted.outputTokens,
        cachedInputTokens: accounted.cachedInputTokens,
      },
    };
  }
}

/** Retry-After is either delay-seconds or an HTTP date; returns ms, or undefined when absent or invalid. */
function parseRetryAfter(header: string | null): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1000 : undefined;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
