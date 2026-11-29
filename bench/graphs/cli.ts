/**
 * Graph bench entry point (`pnpm bench:graphs <command>`). See docs/bench.md.
 *
 *   run      real verifications, one record per claim under bench/graphs/out/<date>/ (costs tokens)
 *   check    structural checks over the records of a run (free)
 *   visual   seeds the records into a temporary SQLite, serves the built app offline and measures
 *            and screenshots every map with Playwright (free; needs `pnpm build` first)
 *   gallery  writes out/<date>/index.html from the check and visual results (free)
 *
 * `check`, `visual` and `gallery` read the newest out/<date> unless `--date YYYY-MM-DD` is given.
 */
import { runChecks } from "./check-run.js";
import { writeGallery } from "./gallery.js";
import { runBench } from "./run.js";
import { runVisual } from "./visual.js";

const [command, ...rest] = process.argv.slice(2);
const commands: Record<string, (argv: readonly string[]) => Promise<void>> = {
  run: runBench,
  check: runChecks,
  visual: runVisual,
  gallery: writeGallery,
};
const handler = command ? commands[command] : undefined;
if (!handler) {
  console.error(`Usage: pnpm bench:graphs <${Object.keys(commands).join("|")}> [options]`);
  process.exitCode = 2;
} else {
  handler(rest).catch((e) => {
    console.error(e instanceof Error ? (e.stack ?? e.message) : e);
    process.exitCode = 1;
  });
}
