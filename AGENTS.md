# AGENTS.md

Instructions for any agent (human or AI) working in this repository. Humans start at the
[README](README.md); the contract for the code is [docs/architecture.md](docs/architecture.md).
Read it before changing code.

## Purpose

Jovellanos fact-checks claims about Spain against official INE statistics. An agent drafts a
verdict; a deterministic notary re-fetches every cited figure from the raw INE API before it is
published. It runs on the user's own machine (no public server), with the model they configure.

## Map

| Path | Holds |
| --- | --- |
| `src/domain/` | Entities and pure services: `Notary`, computations, Spanish number reading. |
| `src/application/` | `VerifyClaim` use case, ports (`ports/`), prompts, draft parser, calculator. |
| `src/adapters/driving/http/` | Hono REST + SSE API; serves `web/dist`. |
| `src/adapters/driven/` | One folder per technology: `ine-mcp`, `ine-api`, `openai-compatible` (the model), `sqlite`, `memory` (doubles). |
| `src/composition/` | Config, adapter wiring and `main.ts`: the only place that reads env or builds adapters. |
| `web/` | Reader interface (Vite, vanilla TypeScript). |
| `test/`, `e2e/` | Cross-cutting tests (port contracts, HTTP, mutation, live smoke) and Playwright specs. |
| `eval/` | Live evaluation: `claims.json` (tuning), `holdout.json` (held-out), `reports/`. |
| `bench/` | Graph bench: real runs whose investigation maps are checked structurally and in a browser; `reports/`. See `docs/bench.md`. |
| `.github/` | CI workflow (`workflows/ci.yml`) and Dependabot (`dependabot.yml`). |
| `Dockerfile`, `compose.yaml` | The image and the Compose file to run it locally; see `docs/running.md`. |
| `docker/` | Image build helpers: checked downloads, the INE MCP build requirements and its Landlock sandbox. |
| `scripts/` | Repository tooling: `check-docs.ts`, `preflight.ts` (setup check, plain Node). |
| `docs/` | Architecture, running locally, evaluation, decision records. |
| `.claude/agents/` | Subagent definitions (`docs-steward`). |

## Rules

- **Hexagonal.** `src/domain` imports nothing outside itself. `src/application` imports only
  `src/domain`. Adapters live in `src/adapters/{driving,driven}/<technology>/` and never import
  each other. Only `src/composition` reads environment variables or instantiates adapters. Every
  driven port has an in-memory double in `src/adapters/driven/memory/`.
- **Truthfulness first.** No figure reaches the reader without a citation the notary verified
  against the raw INE API. Never weaken a notary check, a grounding rule or a test of them to make
  something pass; `pnpm test:mutation` guards this.
- **Minimal change.** Touch only what the task needs and follow the surrounding style.
- **Dependencies.** pnpm only. Prefer the platform (`fetch`, `node:sqlite`). Tests run on Vitest.
  A new dependency needs a reason in the PR description.
- **Language.** Code, comments, docs, commits, PRs and issues in English. Reader-facing UI strings
  and model-written verdict prose in Spanish from Spain (tuteo, never voseo).
- **Secrets.** `.env` is git-ignored. Never commit keys or print them in logs or output.
- **Docs move with the code.** A change to behaviour, configuration, commands or the HTTP API
  updates `README.md`, `docs/` and `.env.example` in the same PR. Docs describe the current code
  only, not past versions or discarded options. Add a new environment variable to
  `src/composition/config.ts`, the table in `docs/architecture.md` and `.env.example`.

## Commands

Run from the repository root; all exist in `package.json`.

| Command | What it does |
| --- | --- |
| `pnpm install` | Install dependencies for the server and `web/`. |
| `pnpm dev` | Server with reload plus the web dev server (needs `.env`, or `JOVELLANOS_OFFLINE=1`). |
| `pnpm build` | Build server (`dist/`) and web (`web/dist/`). |
| `pnpm start` | Run the built server on `HOST`:`PORT` (default `127.0.0.1:8787`). |
| `pnpm preflight` | Check Node, pnpm, uv, the model endpoint and the INE API; says what is missing. |
| `pnpm check` | Biome, docs check, typecheck, tests. Must pass before any PR. |
| `pnpm docs:check` | Env vars documented, `pnpm` scripts in docs exist, relative links resolve. |
| `pnpm test` | Unit and integration tests. |
| `pnpm test:coverage` | Tests with coverage floors on `src/domain`, `src/application`, the adapters and the pure `web/src` modules. |
| `pnpm test:mutation` | Notary mutation sanity: every mutant must be killed. |
| `pnpm test:e2e` | Build, then Playwright against the offline app (port 8799, or `E2E_PORT`). |
| `pnpm eval` | Live evaluation (costs tokens; `--set holdout`, `--truth-only`). See `docs/evaluation.md`. |
| `pnpm bench:graphs` | Graph bench: `run` (costs tokens), `check`, `visual` (after `pnpm build`), `gallery`. See `docs/bench.md`. |
| `pnpm format` | Format with Biome. |

## Testing

- Every behaviour change comes with a test that fails without it. A test that does not exercise
  the change is a false green.
- Core code is tested through the in-memory doubles; adapters through the port contracts in
  `test/contracts/`. Live tests (`test/live`) run only with `LIVE=1`.
- CI runs coverage, mutation, `pnpm check`, build, e2e and a Docker smoke test.
- Never tune prompts against `eval/holdout.json`.

## Git workflow

Trunk-based; `main` is always releasable.

- Branch from `main`: `feat/<scope>`, `fix/<scope>`, `docs/<scope>`, `chore/<scope>`,
  `test/<scope>`, `ci/<scope>`, `refactor/<scope>`.
- Conventional Commits (`feat(ai): ...`, `fix(notary): ...`); the body explains why.
- One concern per PR, squash merge, delete the branch after merge.
- PR description: what changed, why, how it was verified.
