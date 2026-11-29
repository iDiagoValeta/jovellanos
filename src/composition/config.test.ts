import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_INE_MCP_COMMAND, loadConfig, modelProvider } from "./config.js";

describe("loadConfig", () => {
  it("applies the documented defaults", () => {
    const c = loadConfig({ MODEL_API_KEY: "k" });
    expect(c).toMatchObject({
      offline: false,
      host: "127.0.0.1",
      port: 8787,
      databasePath: "./data/jovellanos.db",
      maxAgentSteps: 24,
      ineMcpCommand: DEFAULT_INE_MCP_COMMAND,
      ineApiBaseUrl: "https://servicios.ine.es/wstempus/js/ES",
      trustedProxyHops: 0,
      maxRunsPerDay: 200,
      maxRunsPerIpPerDay: undefined,
      maxRunsPerPrefixPerDay: undefined,
      maxUsdPerDay: 5,
      maxTokensPerRun: 1_000_000,
      runTimeoutMs: 300_000,
      usdPerMillion: { input: 0.3, cachedInput: 0.006, output: 1.2 },
      model: {
        apiKey: "k",
        baseUrl: "https://api.deepseek.com/v1",
        name: "deepseek-flash",
        effort: "low",
        timeoutMs: 60_000,
      },
    });
  });

  it("accepts a reasoning effort, off, and rejects an unknown one", () => {
    expect(loadConfig({ MODEL_API_KEY: "k", MODEL_REASONING_EFFORT: "MAX" }).model.effort).toBe("max");
    expect(loadConfig({ MODEL_API_KEY: "k", MODEL_REASONING_EFFORT: "off" }).model.effort).toBe(undefined);
    expect(() => loadConfig({ MODEL_API_KEY: "k", MODEL_REASONING_EFFORT: "turbo" })).toThrow(ConfigError);
  });

  it("gives slow models more time when asked", () => {
    const c = loadConfig({
      JOVELLANOS_OFFLINE: "1",
      MODEL_TIMEOUT_SECONDS: "300",
      RUN_TIMEOUT_SECONDS: "3600",
    });
    expect([c.model.timeoutMs, c.runTimeoutMs]).toEqual([300_000, 3_600_000]);
    // Node's fetch stops waiting for response headers after 300 s whatever the setting.
    expect(() => loadConfig({ JOVELLANOS_OFFLINE: "1", MODEL_TIMEOUT_SECONDS: "600" })).toThrow(
      "MODEL_TIMEOUT_SECONDS",
    );
    expect(() => loadConfig({ JOVELLANOS_OFFLINE: "1", RUN_TIMEOUT_SECONDS: "1" })).toThrow(
      "RUN_TIMEOUT_SECONDS",
    );
  });

  it("binds to the configured host", () => {
    expect(loadConfig({ JOVELLANOS_OFFLINE: "1", HOST: "0.0.0.0" }).host).toBe("0.0.0.0");
    expect(loadConfig({ JOVELLANOS_OFFLINE: "1", HOST: " " }).host).toBe("127.0.0.1");
  });

  it("talks to a local server with no key, no effort and free tokens", () => {
    const c = loadConfig({ MODEL_BASE_URL: "http://localhost:11434/v1/", MODEL_NAME: "qwen3:4b" });
    expect(c.model).toEqual({
      apiKey: undefined, // pragma: allowlist secret
      baseUrl: "http://localhost:11434/v1",
      name: "qwen3:4b",
      effort: undefined,
      timeoutMs: 60_000,
    });
    expect(c.usdPerMillion).toEqual({ input: 0, cachedInput: 0, output: 0 });
    // A provider with prices sets them.
    expect(
      loadConfig({
        MODEL_BASE_URL: "https://llm.example.test/v1",
        MODEL_NAME: "m",
        MODEL_USD_PER_M_OUTPUT: "2",
      }).usdPerMillion.output,
    ).toBe(2);
  });

  it("sends a key over plain http only to this machine", () => {
    const remote = { MODEL_BASE_URL: "http://llm.example.test/v1", MODEL_NAME: "m" };
    expect(() => loadConfig({ ...remote, MODEL_API_KEY: "k" })).toThrow("https");
    expect(loadConfig(remote).model.apiKey).toBe(undefined);
    expect(
      loadConfig({
        MODEL_BASE_URL: "http://host.docker.internal:11434/v1",
        MODEL_NAME: "m",
        MODEL_API_KEY: "k",
      }).model.apiKey,
    ).toBe("k");
    expect(() => loadConfig({ MODEL_BASE_URL: "file:///etc/passwd", MODEL_NAME: "m" })).toThrow("http(s)");
  });

  it("warns when the spend cap cannot work or the server leaves loopback", () => {
    expect(loadConfig({ MODEL_API_KEY: "k" }).warnings).toEqual([]);
    expect(loadConfig({ MODEL_BASE_URL: "http://localhost:11434/v1", MODEL_NAME: "m" }).warnings).toEqual([]);
    const remote = { MODEL_BASE_URL: "https://llm.example.test/v1", MODEL_NAME: "m", MODEL_API_KEY: "k" };
    expect(loadConfig(remote).warnings).toEqual([expect.stringContaining("MAX_USD_PER_DAY cannot bound")]);
    expect(loadConfig({ ...remote, MODEL_USD_PER_M_OUTPUT: "10" }).warnings).toEqual([]);
    expect(loadConfig({ JOVELLANOS_OFFLINE: "1", HOST: "0.0.0.0" }).warnings).toEqual([
      expect.stringContaining("no login"),
    ]);
  });

  it("reads the extra allowed host names", () => {
    expect(loadConfig({ JOVELLANOS_OFFLINE: "1" }).allowedHosts).toEqual([]);
    expect(loadConfig({ JOVELLANOS_OFFLINE: "1", ALLOWED_HOSTS: " a.lan, b.lan ,," }).allowedHosts).toEqual([
      "a.lan",
      "b.lan",
    ]);
  });

  it("needs a model name away from DeepSeek", () => {
    expect(() => loadConfig({ MODEL_BASE_URL: "http://localhost:11434/v1" })).toThrow("MODEL_NAME");
    expect(loadConfig({ JOVELLANOS_OFFLINE: "1", MODEL_BASE_URL: "http://localhost:11434/v1" }).offline).toBe(
      true,
    );
  });

  it("still reads the earlier DEEPSEEK_* names, and the new names win", () => {
    const old = loadConfig({
      // pragma: allowlist nextline secret
      DEEPSEEK_API_KEY: "old",
      DEEPSEEK_MODEL: "deepseek-pro",
      DEEPSEEK_REASONING_EFFORT: "high",
      DEEPSEEK_USD_PER_M_INPUT: "0.5",
    });
    // pragma: allowlist nextline secret
    expect(old.model).toMatchObject({ apiKey: "old", name: "deepseek-pro", effort: "high" });
    expect(old.usdPerMillion.input).toBe(0.5);
    // pragma: allowlist nextline secret
    expect(loadConfig({ DEEPSEEK_API_KEY: "old", MODEL_API_KEY: "new" }).model.apiKey).toBe("new");
    expect(
      loadConfig({ DEEPSEEK_BASE_URL: "http://localhost:1234/v1", DEEPSEEK_MODEL: "local" }).model.apiKey,
    ).toBe(undefined);
  });

  it("needs an API key for DeepSeek unless offline", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow("MODEL_API_KEY");
    expect(loadConfig({ JOVELLANOS_OFFLINE: "1" })).toMatchObject({ offline: true, databasePath: undefined });
  });

  it("keeps an explicit database path in offline mode", () => {
    expect(loadConfig({ JOVELLANOS_OFFLINE: "1", DATABASE_PATH: "/tmp/x.db" }).databasePath).toBe(
      "/tmp/x.db",
    );
  });

  it("validates numbers and URLs", () => {
    const base = { JOVELLANOS_OFFLINE: "1" };
    expect(() => loadConfig({ ...base, PORT: "abc" })).toThrow("PORT");
    expect(() => loadConfig({ ...base, PORT: "70000" })).toThrow("PORT");
    expect(() => loadConfig({ ...base, MAX_AGENT_STEPS: "0" })).toThrow("MAX_AGENT_STEPS");
    expect(() => loadConfig({ ...base, INE_API_BASE_URL: "nope" })).toThrow("INE_API_BASE_URL");
    expect(loadConfig({ ...base, INE_API_BASE_URL: "https://x.test/api/" }).ineApiBaseUrl).toBe(
      "https://x.test/api",
    );
  });

  it("reads the daily verification caps; per-client and per-network ones are opt-in", () => {
    const base = { JOVELLANOS_OFFLINE: "1" };
    expect(loadConfig({ ...base, MAX_RUNS_PER_DAY: "50", MAX_RUNS_PER_IP_PER_DAY: "5" })).toMatchObject({
      maxRunsPerDay: 50,
      maxRunsPerIpPerDay: 5,
      maxRunsPerPrefixPerDay: undefined,
    });
    expect(loadConfig({ ...base, MAX_RUNS_PER_PREFIX_PER_DAY: "7" }).maxRunsPerPrefixPerDay).toBe(7);
    expect(() => loadConfig({ ...base, MAX_RUNS_PER_PREFIX_PER_DAY: "0" })).toThrow(
      "MAX_RUNS_PER_PREFIX_PER_DAY",
    );
    expect(() => loadConfig({ ...base, MAX_RUNS_PER_DAY: "0" })).toThrow("MAX_RUNS_PER_DAY");
    expect(() => loadConfig({ ...base, MAX_RUNS_PER_IP_PER_DAY: "-1" })).toThrow("MAX_RUNS_PER_IP_PER_DAY");
    expect(() => loadConfig({ ...base, MAX_RUNS_PER_IP_PER_DAY: "many" })).toThrow("MAX_RUNS_PER_IP_PER_DAY");
  });

  it("reads the spend caps and prices", () => {
    const base = { JOVELLANOS_OFFLINE: "1" };
    const c = loadConfig({
      ...base,
      MAX_USD_PER_DAY: "2.5",
      MAX_TOKENS_PER_RUN: "250000",
      MODEL_USD_PER_M_INPUT: "0.27",
      MODEL_USD_PER_M_CACHED_INPUT: "0.07",
      MODEL_USD_PER_M_OUTPUT: "1.1",
    });
    expect(c).toMatchObject({
      maxUsdPerDay: 2.5,
      maxTokensPerRun: 250_000,
      usdPerMillion: { input: 0.27, cachedInput: 0.07, output: 1.1 },
    });
    expect(() => loadConfig({ ...base, MAX_USD_PER_DAY: "0" })).toThrow("MAX_USD_PER_DAY");
    expect(() => loadConfig({ ...base, MAX_USD_PER_DAY: "lots" })).toThrow("MAX_USD_PER_DAY");
    expect(() => loadConfig({ ...base, MAX_TOKENS_PER_RUN: "10" })).toThrow("MAX_TOKENS_PER_RUN");
    expect(() => loadConfig({ ...base, MODEL_USD_PER_M_OUTPUT: "-1" })).toThrow("MODEL_USD_PER_M_OUTPUT");
  });

  it("reads the key from MODEL_API_KEY_FILE, never from both places", () => {
    const files: Record<string, string> = { "/run/secrets/k": "sk-from-file\n", "/empty": "\n" };
    const read = (path: string) => {
      const found = files[path];
      if (found === undefined) throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
      return found;
    };
    expect(loadConfig({ MODEL_API_KEY_FILE: "/run/secrets/k" }, read).model.apiKey).toBe("sk-from-file");
    expect(() => loadConfig({ MODEL_API_KEY_FILE: "/run/secrets/k", MODEL_API_KEY: "k" }, read)).toThrow(
      "not both",
    );
    // The message names the error code, never the path's contents.
    expect(() => loadConfig({ MODEL_API_KEY_FILE: "/missing" }, read)).toThrow("cannot be read: ENOENT");
    expect(() => loadConfig({ MODEL_API_KEY_FILE: "/empty" }, read)).toThrow("MODEL_API_KEY");
    expect(loadConfig({ MODEL_API_KEY_FILE: "/empty", JOVELLANOS_OFFLINE: "1" }, read).model.apiKey).toBe(
      undefined,
    );
  });

  it("reads the trusted proxy hops", () => {
    const hops = (env: Record<string, string>) =>
      loadConfig({ JOVELLANOS_OFFLINE: "1", ...env }).trustedProxyHops;
    expect(hops({})).toBe(0);
    expect(hops({ TRUST_PROXY: "1" })).toBe(1);
    expect(hops({ TRUST_PROXY: "1", TRUSTED_PROXY_HOPS: "2" })).toBe(2);
    expect(hops({ TRUST_PROXY: "1", TRUSTED_PROXY_HOPS: "0" })).toBe(0);
    expect(() => hops({ TRUSTED_PROXY_HOPS: "-1" })).toThrow("TRUSTED_PROXY_HOPS");
  });
});

describe("modelProvider", () => {
  it("names who reads the reader's text, by host name only", () => {
    expect(modelProvider(loadConfig({ MODEL_API_KEY: "k" }))).toEqual({ kind: "deepseek" });
    expect(modelProvider(loadConfig({ JOVELLANOS_OFFLINE: "1" }))).toEqual({ kind: "offline" });
    expect(
      modelProvider(loadConfig({ MODEL_BASE_URL: "http://localhost:11434/v1", MODEL_NAME: "qwen" })),
    ).toEqual({ kind: "local" });
    const other = modelProvider(
      loadConfig({
        MODEL_BASE_URL: "https://user:secret@api.example.com/v1/x?token=t", // pragma: allowlist secret
        MODEL_NAME: "m",
        MODEL_API_KEY: "sk-test", // pragma: allowlist secret
      }),
    );
    // Never the key, the credentials in the URL or its path: the host name alone.
    expect(other).toEqual({ kind: "other", host: "api.example.com" });
    expect(JSON.stringify(other)).not.toMatch(/secret|token|sk-test/);
  });
});
