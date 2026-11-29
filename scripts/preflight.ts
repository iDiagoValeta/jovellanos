/**
 * `pnpm preflight`: checks what running Jovellanos on this machine needs and says what is missing.
 * Plain Node (no dependencies, erasable TypeScript only), so it runs before `pnpm install`:
 *   node --env-file-if-exists=.env scripts/preflight.ts
 * It reads .env like the server does, never prints the key, and only sends GET requests: one to
 * the model endpoint's model list and one to the INE API.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const env = process.env;
let failures = 0;

function report(ok: boolean | "info", label: string, detail: string): void {
  const mark = ok === "info" ? "  -  " : ok ? "  ok " : "  !! ";
  if (ok === false) failures++;
  console.log(`${mark}${label}: ${detail}`);
}

function version(command: string): string | undefined {
  try {
    return execFileSync(command, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .trim()
      .split("\n")[0];
  } catch {
    return undefined;
  }
}

async function get(url: string, headers: Record<string, string> = {}): Promise<Response | string> {
  try {
    return await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : String(e);
    return cause;
  }
}

/** The new variable name, or the earlier DEEPSEEK_* one the server still reads. */
const pick = (name: string, legacy: string): string | undefined =>
  env[name]?.trim() || env[legacy]?.trim() || undefined;

console.log("Jovellanos preflight\n");

const major = Number(process.versions.node.split(".")[0]);
report(major >= 24, "Node", major >= 24 ? process.version : `${process.version}, needs 24 or newer`);

const pnpm = version("pnpm");
report(pnpm !== undefined, "pnpm", pnpm ?? "not found: https://pnpm.io/installation");
report(
  existsSync("node_modules") || "info",
  "Dependencies",
  existsSync("node_modules") ? "installed" : "not installed yet: pnpm install",
);
report(
  existsSync("dist/composition/main.js") || "info",
  "Build",
  existsSync("dist/composition/main.js") ? "built" : "not built yet: pnpm build",
);

const docker = version("docker");
report("info", "Docker", docker ?? "not found (only needed for the Docker path)");

if (env.JOVELLANOS_OFFLINE === "1") {
  report("info", "Mode", "offline demo (JOVELLANOS_OFFLINE=1): no model, uv or INE needed");
} else {
  const ineCommand = env.INE_MCP_COMMAND?.trim() || "uvx";
  if (ineCommand.startsWith("uvx")) {
    const uv = version("uvx");
    report(uv !== undefined, "uv", uv ?? "not found: https://docs.astral.sh/uv/ (starts the INE MCP server)");
  } else {
    report("info", "INE MCP command", "custom INE_MCP_COMMAND, not checked");
  }

  const baseUrl = (pick("MODEL_BASE_URL", "DEEPSEEK_BASE_URL") ?? "https://api.deepseek.com/v1").replace(
    /\/+$/,
    "",
  );
  const keyFile = pick("MODEL_API_KEY_FILE", "DEEPSEEK_API_KEY_FILE");
  let key = pick("MODEL_API_KEY", "DEEPSEEK_API_KEY");
  if (key === undefined && keyFile !== undefined) {
    try {
      key = readFileSync(keyFile, "utf8").trim() || undefined;
    } catch {
      report(false, "API key file", `cannot read ${keyFile}`);
    }
  }
  const name =
    pick("MODEL_NAME", "DEEPSEEK_MODEL") ??
    (baseUrl.includes("api.deepseek.com") ? "deepseek-flash" : undefined);
  if (baseUrl.includes("api.deepseek.com") && key === undefined) {
    report(
      false,
      "Model",
      "no MODEL_API_KEY for DeepSeek: add it to .env, point MODEL_BASE_URL at another server, or set JOVELLANOS_OFFLINE=1",
    );
  } else if (name === undefined) {
    report(false, "Model", `MODEL_NAME is needed for ${baseUrl}`);
  } else {
    const res = await get(`${baseUrl}/models`, key ? { authorization: `Bearer ${key}` } : {});
    if (typeof res === "string") {
      report(false, "Model", `${baseUrl} is not reachable (${res}); is the server running?`);
    } else if (res.status === 401 || res.status === 403) {
      report(false, "Model", `${baseUrl} refused the key (HTTP ${res.status})`);
    } else if (!res.ok) {
      report(false, "Model", `${baseUrl}/models answered HTTP ${res.status}`);
    } else {
      const body = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
      const ids = (body.data ?? []).map((m) => m.id);
      // Ollama lists a model without a tag as name:latest.
      const listed = ids.length === 0 || ids.includes(name) || ids.includes(`${name}:latest`);
      report(
        listed,
        "Model",
        listed
          ? `${name} at ${baseUrl}`
          : `${name} is not among the models of ${baseUrl}: ${ids.slice(0, 8).join(", ")}`,
      );
    }
  }

  const ine = (env.INE_API_BASE_URL?.trim() || "https://servicios.ine.es/wstempus/js/ES").replace(/\/+$/, "");
  const res = await get(`${ine}/OPERACION/IPC`);
  report(
    typeof res !== "string" && res.ok,
    "INE API",
    typeof res === "string" ? `not reachable (${res})` : res.ok ? ine : `answered HTTP ${res.status}`,
  );
}

console.log(failures === 0 ? "\nReady." : `\n${failures} problem(s) to fix before a real verification.`);
process.exit(failures === 0 ? 0 : 1);
