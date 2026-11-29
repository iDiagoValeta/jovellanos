/** Environment configuration (the only place that reads it). See the table in docs/architecture.md. */
import { readFileSync } from "node:fs";
import { REASONING_EFFORTS, type ReasoningEffort } from "../adapters/driven/openai-compatible/index.js";

export interface Config {
  readonly offline: boolean;
  /** Interface the HTTP server listens on. Loopback by default, so the app is not exposed on the LAN. */
  readonly host: string;
  /** Host names served besides the loopback ones (DNS-rebinding guard); empty by default. */
  readonly allowedHosts: readonly string[];
  readonly port: number;
  readonly databasePath: string | undefined;
  readonly maxAgentSteps: number;
  readonly ineMcpCommand: string;
  readonly ineApiBaseUrl: string;
  /** Any OpenAI-compatible Chat Completions endpoint: DeepSeek by default, or a local server. */
  readonly model: {
    /** Undefined for endpoints that need none (a local server). */
    readonly apiKey: string | undefined;
    readonly baseUrl: string;
    readonly name: string;
    /** Undefined: the request carries no `reasoning_effort`. */
    readonly effort: ReasoningEffort | undefined;
    /** One model request, per attempt (a slow local model needs more). */
    readonly timeoutMs: number;
  };
  /** Whole-verification deadline. */
  readonly runTimeoutMs: number;
  /** Reverse proxies in front of the server whose X-Forwarded-For entries are trusted (0 = none). */
  readonly trustedProxyHops: number;
  /** Verifications started per rolling 24 hours, all clients together (persisted with the data). */
  readonly maxRunsPerDay: number;
  /** Verifications per rolling 24 hours from one client (IPv4 address or IPv6 /64); undefined = no cap. */
  readonly maxRunsPerIpPerDay: number | undefined;
  /** Verifications per rolling 24 hours from one network (IPv4 /24 or IPv6 /48); undefined = no cap. */
  readonly maxRunsPerPrefixPerDay: number | undefined;
  /** Estimated model spend per rolling 24 hours, USD (persisted with the data). */
  readonly maxUsdPerDay: number;
  /** Model tokens (input plus output) one verification may use before it is stopped. */
  readonly maxTokensPerRun: number;
  /** Model prices used to estimate the spend, USD per million tokens. */
  readonly usdPerMillion: { readonly input: number; readonly cachedInput: number; readonly output: number };
  /** Settings that work but deserve a line at startup (main.ts prints them). */
  readonly warnings: readonly string[];
}

export const DEFAULT_INE_MCP_COMMAND =
  "uvx --from git+https://github.com/es-ine/mcp@814f02bc307bb71631ceb96404156ddbdcb76e4e ine-mcp";

export const DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";

/**
 * Earlier names of the model variables, from when DeepSeek was the only provider. Each is read
 * when its new name is unset, so an existing .env keeps working.
 */
export const LEGACY_NAMES: Readonly<Record<string, string>> = {
  // Variable names, not secrets: the marks below tell secret scanners so.
  MODEL_API_KEY: "DEEPSEEK_API_KEY", // pragma: allowlist secret
  MODEL_API_KEY_FILE: "DEEPSEEK_API_KEY_FILE", // pragma: allowlist secret
  MODEL_BASE_URL: "DEEPSEEK_BASE_URL",
  MODEL_NAME: "DEEPSEEK_MODEL",
  MODEL_REASONING_EFFORT: "DEEPSEEK_REASONING_EFFORT",
  MODEL_USD_PER_M_INPUT: "DEEPSEEK_USD_PER_M_INPUT",
  MODEL_USD_PER_M_CACHED_INPUT: "DEEPSEEK_USD_PER_M_CACHED_INPUT",
  MODEL_USD_PER_M_OUTPUT: "DEEPSEEK_USD_PER_M_OUTPUT",
};

/** Host names that mean "this machine" for a model endpoint (Docker reaches the host as the last one). */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "host.docker.internal"]);
const isLocalHost = (hostname: string): boolean =>
  LOCAL_HOSTS.has(hostname) || hostname.endsWith(".localhost");
const LOOPBACK_BINDS = new Set(["127.0.0.1", "::1", "localhost"]);

/**
 * Who reads what the reader writes, for the notice page: DeepSeek, a model on this machine, another
 * provider (by host name, never the key or the full URL), or nobody in the offline demo.
 */
export type ModelProvider =
  | { readonly kind: "deepseek" | "local" | "offline" }
  | { readonly kind: "other"; readonly host: string };

export function modelProvider(config: Pick<Config, "offline" | "model">): ModelProvider {
  if (config.offline) return { kind: "offline" };
  const host = new URL(config.model.baseUrl).hostname;
  if (host === new URL(DEEPSEEK_BASE_URL).hostname) return { kind: "deepseek" };
  if (isLocalHost(host)) return { kind: "local" };
  return { kind: "other", host };
}

/** DeepSeek's prices (USD per million tokens), the spend estimate's default on its endpoint. */
const DEEPSEEK_PRICES = { input: 0.3, cachedInput: 0.006, output: 1.2 } as const;

export class ConfigError extends Error {}

type Env = Readonly<Record<string, string | undefined>>;

function withLegacyNames(env: Env): Env {
  const out: Record<string, string | undefined> = { ...env };
  for (const [name, legacy] of Object.entries(LEGACY_NAMES)) {
    if ((out[name]?.trim() ?? "") === "" && out[legacy] !== undefined) out[name] = out[legacy];
  }
  return out;
}

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max} (got "${raw}")`);
  }
  return n;
}

/** An integer cap that is off (undefined) unless the variable is set. */
function optionalInteger(env: Env, name: string, min: number, max: number): number | undefined {
  const raw = env[name];
  return raw === undefined || raw.trim() === "" ? undefined : integer(env, name, 0, min, max);
}

function decimal(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ConfigError(`${name} must be a number between ${min} and ${max} (got "${raw}")`);
  }
  return n;
}

/** The key from MODEL_API_KEY, or from the file MODEL_API_KEY_FILE names (never both). */
function apiKey(env: Env, readFile: (path: string) => string): string | undefined {
  const inline = env.MODEL_API_KEY?.trim() || undefined;
  const path = env.MODEL_API_KEY_FILE?.trim() || undefined;
  if (path === undefined) return inline;
  if (inline !== undefined) throw new ConfigError("Set MODEL_API_KEY or MODEL_API_KEY_FILE, not both");
  try {
    return readFile(path).trim() || undefined;
  } catch (e) {
    throw new ConfigError(
      `MODEL_API_KEY_FILE cannot be read: ${e instanceof Error && "code" in e ? String(e.code) : "error"}`,
    );
  }
}

function url(env: Env, name: string, fallback: string): string {
  const raw = env[name]?.trim() || fallback;
  try {
    new URL(raw);
  } catch {
    throw new ConfigError(`${name} must be a URL (got "${raw}")`);
  }
  return raw.replace(/\/+$/, "");
}

/** `off` (or unset away from DeepSeek) sends no reasoning_effort: many servers reject the field. */
function effort(env: Env, onDeepseek: boolean): ReasoningEffort | undefined {
  const raw = env.MODEL_REASONING_EFFORT?.trim().toLowerCase() || (onDeepseek ? "low" : "off");
  if (raw === "off") return undefined;
  const found = REASONING_EFFORTS.find((e) => e === raw);
  if (!found)
    throw new ConfigError(
      `MODEL_REASONING_EFFORT must be off or one of ${REASONING_EFFORTS.join(", ")} (got "${raw}")`,
    );
  return found;
}

export function loadConfig(
  rawEnv: Env,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): Config {
  const env = withLegacyNames(rawEnv);
  const offline = env.JOVELLANOS_OFFLINE === "1";
  const baseUrl = url(env, "MODEL_BASE_URL", DEEPSEEK_BASE_URL);
  const endpoint = new URL(baseUrl);
  const onDeepseek = endpoint.hostname === new URL(DEEPSEEK_BASE_URL).hostname;
  const local = isLocalHost(endpoint.hostname);
  if (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") {
    throw new ConfigError(`MODEL_BASE_URL must be an http(s) URL (got "${baseUrl}")`);
  }
  const key = apiKey(env, readFile);
  if (key !== undefined && endpoint.protocol === "http:" && !local) {
    throw new ConfigError("MODEL_BASE_URL must use https to send MODEL_API_KEY to another machine");
  }
  if (!offline && onDeepseek && key === undefined) {
    throw new ConfigError(
      "MODEL_API_KEY (or MODEL_API_KEY_FILE) is required for DeepSeek; point MODEL_BASE_URL at another endpoint, or set JOVELLANOS_OFFLINE=1 for the offline demo",
    );
  }
  const name = env.MODEL_NAME?.trim() || (onDeepseek ? "deepseek-flash" : undefined);
  if (!offline && name === undefined) {
    throw new ConfigError("MODEL_NAME is required when MODEL_BASE_URL is not DeepSeek's endpoint");
  }
  const host = env.HOST?.trim() || "127.0.0.1";
  const priceNames = ["MODEL_USD_PER_M_INPUT", "MODEL_USD_PER_M_CACHED_INPUT", "MODEL_USD_PER_M_OUTPUT"];
  const pricesSet = priceNames.some((n) => (env[n]?.trim() ?? "") !== "");
  const prices = onDeepseek ? DEEPSEEK_PRICES : { input: 0, cachedInput: 0, output: 0 };
  const warnings: string[] = [];
  if (!LOOPBACK_BINDS.has(host)) {
    warnings.push(
      `HOST=${host}: the server accepts connections from other machines and has no login. Unless only a container port published on 127.0.0.1 leads to it (as with compose.yaml), anyone on your network can use it and spend your model credit`,
    );
  }
  if (!offline && !onDeepseek && !local && !pricesSet) {
    warnings.push(
      "MODEL_USD_PER_M_* are unset for a remote model provider, so MAX_USD_PER_DAY cannot bound the spend; only MAX_RUNS_PER_DAY and MAX_TOKENS_PER_RUN do. Set your provider's prices",
    );
  }
  const databasePath = env.DATABASE_PATH?.trim() || undefined;
  return {
    offline,
    host,
    allowedHosts: (env.ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim())
      .filter((h) => h !== ""),
    port: integer(env, "PORT", 8787, 1, 65535),
    // The offline demo keeps its dictámenes in memory unless a path is given.
    databasePath: databasePath ?? (offline ? undefined : "./data/jovellanos.db"),
    maxAgentSteps: integer(env, "MAX_AGENT_STEPS", 24, 1, 100),
    ineMcpCommand: env.INE_MCP_COMMAND?.trim() || DEFAULT_INE_MCP_COMMAND,
    ineApiBaseUrl: url(env, "INE_API_BASE_URL", "https://servicios.ine.es/wstempus/js/ES"),
    model: {
      apiKey: key,
      baseUrl,
      name: name ?? "offline",
      effort: effort(env, onDeepseek),
      // At most 300: Node's fetch gives up on a response whose headers take longer than that.
      timeoutMs: integer(env, "MODEL_TIMEOUT_SECONDS", 60, 5, 300) * 1000,
    },
    runTimeoutMs: integer(env, "RUN_TIMEOUT_SECONDS", 300, 30, 86_400) * 1000,
    // TRUST_PROXY=1 means "one proxy"; TRUSTED_PROXY_HOPS sets the exact number (and wins).
    trustedProxyHops: integer(env, "TRUSTED_PROXY_HOPS", env.TRUST_PROXY === "1" ? 1 : 0, 0, 10),
    maxRunsPerDay: integer(env, "MAX_RUNS_PER_DAY", 200, 1, 1_000_000),
    // Per-client and per-network caps only make sense when several people share one server.
    maxRunsPerIpPerDay: optionalInteger(env, "MAX_RUNS_PER_IP_PER_DAY", 1, 1_000_000),
    maxRunsPerPrefixPerDay: optionalInteger(env, "MAX_RUNS_PER_PREFIX_PER_DAY", 1, 1_000_000),
    maxUsdPerDay: decimal(env, "MAX_USD_PER_DAY", 5, 0.01, 100_000),
    // Room for a long exploration: a home-page example claim once used 515 477 tokens and two bench
    // runs also passed 500 000, while the largest held-out run used 338 720. About 0.08 USD on DeepSeek.
    maxTokensPerRun: integer(env, "MAX_TOKENS_PER_RUN", 1_000_000, 1000, 100_000_000),
    usdPerMillion: {
      input: decimal(env, "MODEL_USD_PER_M_INPUT", prices.input, 0, 1000),
      cachedInput: decimal(env, "MODEL_USD_PER_M_CACHED_INPUT", prices.cachedInput, 0, 1000),
      output: decimal(env, "MODEL_USD_PER_M_OUTPUT", prices.output, 0, 1000),
    },
    warnings,
  };
}
