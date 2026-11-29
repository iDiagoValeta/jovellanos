# 1. Explore with the official INE MCP, verify with the raw INE API

**Decision.** The agent finds series through the official INE MCP server (`es-ine/mcp`, run
unmodified as a separate stdio process). The notary re-fetches every cited figure from the raw INE
JSON API (`DATOS_SERIE`). A citation stands only when both paths agree.

**Why.** A verdict is only as good as its numbers. If the same channel supplied and confirmed a
figure, a parsing mistake or a misread table would confirm itself. Two independent paths make a
fabricated or misread value fail. INE's own MCP server already implements the INE catalogue and its step-by-step navigation. It is
EUPL-1.2 licensed and runs as a separate process, so that licence stays out of this codebase.

**Consequences.** Both paths are ports (`ResearchToolbox`, `StatisticsLedger`) with in-memory
doubles, so the core tests need neither. `test/adapters-agree.test.ts` checks that both paths build the same period labels for the same
observations. The MCP version is pinned in `INE_MCP_COMMAND` and the Dockerfile.
