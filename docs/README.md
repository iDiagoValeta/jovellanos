# Documentation

| Document | Read it for |
| --- | --- |
| [architecture.md](architecture.md) | The contract: principles, verdicts, verification flow, trace map, ports, HTTP API, configuration table, grounding rules. |
| [running.md](running.md) | Running it on your machine: choosing a model (DeepSeek, another provider, a local one), what leaves the machine, Docker and the INE MCP sandbox, Node, data and logs, upgrading the INE MCP pin. |
| [evaluation.md](evaluation.md) | How the live evaluation works, tuning versus held-out sets, metrics, adding a claim. |
| [bench.md](bench.md) | The graph bench: real runs whose investigation maps are checked structurally and in a browser. |
| [decisions/](decisions/) | Short records of the decisions the code currently rests on. |

Reports of past evaluation runs are in [../eval/reports](../eval/reports); graph bench reports in
[../bench/reports](../bench/reports). The project overview
is the [README](../README.md); rules for agents are in [AGENTS.md](../AGENTS.md).

Documentation describes the code as it is now. A change to behaviour, configuration or commands
updates the docs in the same pull request; `pnpm docs:check` catches the mechanical drift.
