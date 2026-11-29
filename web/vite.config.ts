import type { PluginOption } from "vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(async ({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const mock = command === "serve" && (env.VITE_MOCK ?? process.env.VITE_MOCK) === "1";
  const plugins: PluginOption[] = [];
  // Dynamic import: the mock module is never even resolved by `vite build`.
  if (mock) plugins.push((await import("./mock/plugin.ts")).mockApi());

  return {
    plugins,
    server: {
      port: 5173,
      strictPort: true,
      proxy: { "/api": { target: "http://localhost:8787", changeOrigin: false } },
    },
    build: { outDir: "dist", sourcemap: false },
  };
});
