# 5. One INE MCP session per run

**Decision.** Every verification opens its own `ResearchToolbox`, which starts its own INE MCP
server process, and closes it when the investigation ends.

**Why.** The INE MCP server enforces a step order (operation, table, variables, series, data) and
keeps state per session. Sharing one session between concurrent verifications would mix their
steps and break that order. Per-run sessions isolate runs and let the adapter keep the per-session
state that builds the trace map.

**Consequences.** Runs are capped (four at a time, `503` beyond that), since each holds a child
process. Shutdown aborts runs and waits for their sessions to close, so no child outlives the
server.
