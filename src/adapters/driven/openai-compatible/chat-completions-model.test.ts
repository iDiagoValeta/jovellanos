import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../application/ports/index.js";
import { ChatCompletionsModel, ModelEndpointError, type ModelUsage } from "./chat-completions-model.js";

afterEach(() => vi.useRealTimers());

const KEY = "sk-test-secret";
const BASE = "https://api.example.test/v1/";

type Reply = Response | Error;
function fakeFetch(...replies: Reply[]) {
  const calls: { url: string; init: RequestInit; body: Record<string, unknown> }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {}, body: JSON.parse(String(init?.body ?? "{}")) });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r === undefined) throw new Error("no reply scripted");
    if (r instanceof Error) throw r;
    return r.clone();
  }) as typeof fetch;
  return { fn, calls };
}
const reply = (message: Record<string, unknown>, usage: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ choices: [{ message }], usage }), { status: 200 });
const status = (code: number, body = "boom", headers: Record<string, string> = {}) =>
  new Response(body, { status: code, headers });

const model = (f: typeof fetch, extra: Partial<ConstructorParameters<typeof ChatCompletionsModel>[0]> = {}) =>
  new ChatCompletionsModel({
    apiKey: KEY,
    baseUrl: BASE,
    model: "deepseek-flash",
    fetch: f,
    retryDelayMs: 1,
    ...extra,
  });

const conversation: ChatMessage[] = [
  { role: "system", content: "sys" },
  { role: "user", content: "claim" },
  {
    role: "assistant",
    content: "",
    reasoning: "thinking",
    toolCalls: [{ id: "call_1", name: "calcular", arguments: '{"kind":"sum","values":[1,2]}' }],
  },
  { role: "tool", toolCallId: "call_1", content: '{"result":3}' },
];

describe("ChatCompletionsModel request", () => {
  it("posts to chat/completions with auth, effort, tools and the conversation", async () => {
    const { fn, calls } = fakeFetch(reply({ content: "ok" }));
    await model(fn, { effort: "low" }).complete({
      messages: conversation,
      tools: [{ name: "calcular", description: "d", parameters: { type: "object" } }],
    });
    const [call] = calls;
    expect(call?.url).toBe("https://api.example.test/v1/chat/completions");
    expect(((call?.init.headers ?? {}) as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(call?.body).toMatchObject({
      model: "deepseek-flash",
      reasoning_effort: "low",
      tools: [{ type: "function", function: { name: "calcular", description: "d" } }],
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "claim" },
        {
          role: "assistant",
          content: "",
          reasoning_content: "thinking",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "calcular", arguments: '{"kind":"sum","values":[1,2]}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: '{"result":3}' },
      ],
    });
    expect(call?.body).not.toHaveProperty("response_format");
  });

  it("sends no reasoning_effort when none is configured", async () => {
    const { fn, calls } = fakeFetch(reply({ content: "ok" }));
    await model(fn).complete({ messages: conversation });
    expect(calls[0]?.body).not.toHaveProperty("reasoning_effort");
  });

  it("sends no Authorization header without a key (a local server)", async () => {
    const { fn, calls } = fakeFetch(reply({ content: "ok" }));
    await new ChatCompletionsModel({ baseUrl: BASE, model: "qwen3", fetch: fn }).complete({
      messages: conversation,
    });
    expect(calls[0]?.init.headers).not.toHaveProperty("authorization");
  });

  it("uses the configured effort", async () => {
    const { fn, calls } = fakeFetch(reply({ content: "ok" }));
    await model(fn, { effort: "max" }).complete({ messages: conversation });
    expect(calls[0]?.body.reasoning_effort).toBe("max");
  });

  it("asks for a JSON object and offers no tools on a JSON turn", async () => {
    const { fn, calls } = fakeFetch(reply({ content: "{}" }));
    await model(fn).complete({
      messages: conversation,
      json: true,
      tools: [{ name: "t", description: "d", parameters: {} }],
    });
    expect(calls[0]?.body.response_format).toEqual({ type: "json_object" });
    expect(calls[0]?.body).not.toHaveProperty("tools");
  });

  it("omits reasoning_content and tool_calls when there are none", async () => {
    const { fn, calls } = fakeFetch(reply({ content: "ok" }));
    await model(fn).complete({ messages: [{ role: "assistant", content: "hi" }] });
    expect(calls[0]?.body.messages).toEqual([{ role: "assistant", content: "hi" }]);
  });
});

describe("ChatCompletionsModel response", () => {
  it("maps content, tool calls, reasoning and usage", async () => {
    const seen: ModelUsage[] = [];
    const { fn } = fakeFetch(
      reply(
        {
          content: null,
          reasoning_content: "because",
          tool_calls: [{ id: "c9", type: "function", function: { name: "calcular", arguments: "{}" } }],
        },
        {
          prompt_tokens: 100,
          completion_tokens: 40,
          prompt_cache_hit_tokens: 60,
          completion_tokens_details: { reasoning_tokens: 25 },
        },
      ),
    );
    const turn = await model(fn, { onUsage: (u) => seen.push(u) }).complete({ messages: conversation });
    expect(turn).toEqual({
      content: "",
      reasoning: "because",
      toolCalls: [{ id: "c9", name: "calcular", arguments: "{}" }],
      usage: { inputTokens: 100, outputTokens: 40, cachedInputTokens: 60 },
    });
    expect(seen).toEqual([
      { inputTokens: 100, outputTokens: 40, cachedInputTokens: 60, reasoningTokens: 25 },
    ]);
  });

  it("reads cached input from the OpenAI usage field when DeepSeek's is absent", async () => {
    const seen: ModelUsage[] = [];
    const { fn } = fakeFetch(
      reply(
        { content: "ok" },
        { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 30 } },
      ),
    );
    await model(fn, { onUsage: (u) => seen.push(u) }).complete({ messages: conversation });
    expect(seen[0]?.cachedInputTokens).toBe(30);
  });

  it("rejects an answer without a message", async () => {
    const { fn } = fakeFetch(new Response(JSON.stringify({ choices: [] }), { status: 200 }));
    await expect(model(fn).complete({ messages: conversation })).rejects.toThrow("no message");
  });
});

describe("ChatCompletionsModel failures", () => {
  it("retries 429 and 5xx with backoff, then succeeds", async () => {
    const { fn, calls } = fakeFetch(status(429), status(503), reply({ content: "ok" }));
    const turn = await model(fn).complete({ messages: conversation });
    expect(turn.content).toBe("ok");
    expect(calls).toHaveLength(3);
  });

  it("retries a network failure", async () => {
    const { fn, calls } = fakeFetch(new TypeError("fetch failed"), reply({ content: "ok" }));
    expect((await model(fn).complete({ messages: conversation })).content).toBe("ok");
    expect(calls).toHaveLength(2);
  });

  it("gives up after maxRetries and reports the status", async () => {
    const { fn, calls } = fakeFetch(status(500, "down"));
    const err = await model(fn, { maxRetries: 2 })
      .complete({ messages: conversation })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ModelEndpointError);
    expect(err.status).toBe(500);
    expect(calls).toHaveLength(3);
  });

  it("does not retry a 4xx", async () => {
    const { fn, calls } = fakeFetch(status(422, "bad field"));
    await expect(model(fn).complete({ messages: conversation })).rejects.toThrow("422");
    expect(calls).toHaveLength(1);
  });

  it("honours a short Retry-After on 429 over a longer backoff", async () => {
    vi.useFakeTimers();
    const { fn, calls } = fakeFetch(status(429, "slow", { "retry-after": "0.01" }), reply({ content: "ok" }));
    const pending = model(fn, { retryDelayMs: 5000 }).complete({ messages: conversation });
    await vi.advanceTimersByTimeAsync(10);
    await pending;
    expect(calls).toHaveLength(2);
  });

  it("caps a huge Retry-After at 30 s", async () => {
    vi.useFakeTimers();
    const { fn, calls } = fakeFetch(
      status(429, "slow", { "retry-after": "99999" }),
      reply({ content: "ok" }),
    );
    const pending = model(fn).complete({ messages: conversation });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(calls).toHaveLength(2);
  });

  it("times out a hanging request and retries it", async () => {
    let n = 0;
    const fn = ((_url: string, init?: RequestInit) => {
      n++;
      if (n === 1)
        return new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      return Promise.resolve(reply({ content: "ok" }));
    }) as unknown as typeof fetch;
    const turn = await model(fn, { timeoutMs: 20 }).complete({ messages: conversation });
    expect(turn.content).toBe("ok");
    expect(n).toBe(2);
  });

  it("stops at once when the caller aborts", async () => {
    const { fn, calls } = fakeFetch(status(500));
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(model(fn).complete({ messages: conversation, signal: controller.signal })).rejects.toThrow(
      "cancelled",
    );
    expect(calls).toHaveLength(0);
  });

  it("honours an HTTP-date Retry-After", async () => {
    // A fixed clock half a second into the second: the date (1 s resolution) is 1.5 s away.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T10:00:00.500Z"));
    const at = new Date("2026-11-28T10:00:02.000Z").toUTCString();
    const { fn, calls } = fakeFetch(status(429, "slow", { "retry-after": at }), reply({ content: "ok" }));
    const pending = model(fn, { retryDelayMs: 1 }).complete({ messages: conversation });
    // The date, not the 1 ms backoff, decides how long to wait.
    await vi.advanceTimersByTimeAsync(1499);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(calls).toHaveLength(2);
  });

  it("does not retry at all with maxRetries 0", async () => {
    const { fn, calls } = fakeFetch(status(503, "down"));
    await expect(model(fn, { maxRetries: 0 }).complete({ messages: conversation })).rejects.toThrow("503");
    expect(calls).toHaveLength(1);
  });

  it("stops waiting when the caller aborts during backoff", async () => {
    const { fn, calls } = fakeFetch(status(503, "down"), reply({ content: "ok" }));
    const controller = new AbortController();
    const pending = model(fn, { retryDelayMs: 60_000 }).complete({
      messages: conversation,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(new Error("cancelled")), 30);
    await expect(pending).rejects.toThrow("cancelled");
    expect(calls).toHaveLength(1);
  });

  it("does not let a failing usage callback fail the request", async () => {
    const { fn } = fakeFetch(reply({ content: "ok" }));
    const turn = await model(fn, {
      onUsage: () => {
        throw new Error("meter broke");
      },
    }).complete({ messages: conversation });
    expect(turn.content).toBe("ok");
  });

  it("redacts a key that the server echoes back", async () => {
    const { fn } = fakeFetch(status(401, `invalid key ${KEY}`));
    const err = await model(fn)
      .complete({ messages: conversation })
      .catch((e) => e);
    expect(String(err.message)).toContain("[redacted]");
    expect(String(err.message)).not.toContain(KEY);
  });

  it("never puts the key in an error", async () => {
    const { fn } = fakeFetch(status(401, "unauthorized"));
    const err = await model(fn)
      .complete({ messages: conversation })
      .catch((e) => e);
    expect(String(err.message)).not.toContain(KEY);
  });
});
