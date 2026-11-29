/** Composition root: reads the environment, builds the server (see server.ts), serves HTTP. */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { ConfigError, loadConfig } from "./config.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  for (const warning of config.warnings) console.warn(`Warning: ${warning}.`);
  const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
  const { app, verify, converse, closeStores } = await createServer(
    config,
    existsSync(webRoot) ? { webRoot } : {},
  );
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    // Loopback (the default) is a URL to open. On another address (the Docker image's 0.0.0.0) the
    // URL depends on how the port is published, so only the address is shown.
    const loopback = ["127.0.0.1", "::1", "localhost"].includes(config.host);
    const where = loopback
      ? `on http://localhost:${info.port}`
      : `listening on ${config.host.includes(":") ? `[${config.host}]` : config.host}:${info.port}`;
    console.log(
      `Jovellanos ${where}${config.offline ? " (offline demo)" : ` (model ${config.model.name})`}${existsSync(webRoot) ? "" : " (API only: web/dist not built)"}`,
    );
  });

  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log(`${signal}: shutting down`);
    // Safety net: never hang on a stuck connection.
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    void (async () => {
      // Ending the runs ends their SSE streams and closes their INE MCP sessions.
      await Promise.all([verify.shutdown(5000), converse.shutdown(5000)]);
      if ("closeAllConnections" in server) server.closeAllConnections();
      server.close(() => {
        closeStores();
        process.exit(0);
      });
    })();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((e) => {
  console.error(
    e instanceof ConfigError ? `Configuration error: ${e.message}` : e instanceof Error ? e.message : e,
  );
  process.exit(1);
});
