# Contributing

Thanks for helping. Jovellanos is small and opinionated; these few rules keep it trustworthy.

1. **Read [AGENTS.md](AGENTS.md)** (rules for anyone, human or AI) and
   [docs/architecture.md](docs/architecture.md) (the contract) before changing code.
2. **Set up:** Node 24 or newer, pnpm and uv, then `pnpm install`. `JOVELLANOS_OFFLINE=1 pnpm dev`
   runs everything with no key.
3. **Before a pull request:** `pnpm check` must pass, and `pnpm test:mutation` and `pnpm test:e2e`
   when you touch the notary, the application or the web app. A behaviour change comes with a test
   that fails without it.
4. **Never weaken the notary**, a grounding rule or one of their tests to make something pass.
5. **Docs move with the code:** a change to behaviour, configuration or commands updates
   `README.md`, `docs/` and `.env.example` in the same pull request (`pnpm docs:check` helps).
6. **Language:** code, docs and commits in English; reader-facing text and verdict prose in
   Spanish from Spain (tuteo).
7. **Commits:** Conventional Commits (`fix(notary): ...`) with the why in the body; one concern per
   pull request.
8. **Secrets:** never commit `.env`, keys or personal data. Report a security problem privately
   to the maintainer rather than in a public issue.

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
