/**
 * Vitest configuration used only by `pnpm test:mutation`: it loads one mutant of the notary
 * (NOTARY_MUTANT=<index>) by rewriting the module source in memory.
 */
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { MUTANTS } from "./mutants.js";

const root = resolve(import.meta.dirname, "../..");
const mutant =
  process.env.NOTARY_MUTANT === undefined ? undefined : MUTANTS[Number(process.env.NOTARY_MUTANT)];

export default defineConfig({
  root,
  plugins: [
    {
      name: "notary-mutant",
      enforce: "pre",
      transform(code, id) {
        if (mutant === undefined || id !== resolve(root, mutant.file)) return null;
        return { code: mutant.apply(code), map: null };
      },
    },
  ],
  test: {
    environment: "node",
    // The persistent module cache would replay the first mutant for every later run.
    fsModuleCache: false,
    // The existing unit suites of the core: the notary and its use case.
    include: ["src/domain/**/*.test.ts", "src/application/**/*.test.ts"],
  },
});
