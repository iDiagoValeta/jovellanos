# Jovellanos

Jovellanos is a fact-checking desk for claims about Spain. An agent investigates a claim in the
official statistics of INE (Instituto Nacional de Estadística) and issues a *dictamen*: a verdict
plus every figure it relied on, each traced to an exact INE series, period and value, and each
re-fetched by a deterministic notary from the raw INE API before anything is published.

It runs on your own computer, as a local assistant: there is no public server and no account.
You bring the model: DeepSeek by default (about 0.01 USD per verification), any OpenAI-compatible
provider, or a model running on your machine.

The interface is a conversation: the claim is your message and the dictamen is the reply, with
your own history of past claims on the side, kept in your browser only if you agree (no cookies,
no analytics). An `/aviso` page says what a verdict covers and what is stored where. The
investigation is drawn, live, as a transit map in a side panel: every figure is a station traced back to its INE series, and the verdict is the terminus.
The text of the interface and of the verdicts is in Spanish.

[![Demo: a claim checked live with its map, the verdict with its sources, and a follow-up question (70 s, captions in Spanish)](site/video/jovellanos-demo-poster.jpg)](https://idiagovaleta.github.io/jovellanos/video/jovellanos-demo-1440p.mp4)

A real verification, recorded from the app: [watch the demo](https://idiagovaleta.github.io/jovellanos/video/jovellanos-demo-1440p.mp4)
(2560 × 1440, 70 s, waits sped up and labelled, captions in Spanish).

## How it works

```mermaid
flowchart LR
  claim([Claim]) --> agent["Agent<br/>reasoning model + calculator"]
  agent <-->|explores| mcp["Official INE MCP server"]
  agent --> draft["Draft dictamen<br/>verdict, citations, computations"]
  draft --> notary{"Notary"}
  api[("Raw INE JSON API")] -->|every cited figure re-fetched| notary
  notary -->|objections| repair["One repair round"]
  repair --> notary
  notary -->|all checks pass| dictamen(["Dictamen"])
  notary -->|still failing| unverifiable(["Downgraded to unverifiable"])
```

The agent explores INE through its official MCP server, never through the notary's channel. The
notary then checks, in plain code and without the model: each cited series appeared in the
investigation, each value equals what the raw API returns for that series and period, each
computation recomputes exactly, and every number in the prose matches a citation or a computation.
A dictamen that cannot pass is published as `unverifiable`, listing the objections, rather than
with a figure nobody could confirm.

## Verdicts

| Verdict | Reader label | Meaning |
| --- | --- | --- |
| `justified` | Justificada | INE data supports the claim as stated. |
| `unjustified` | Injustificada | INE data contradicts the claim. |
| `misleading` | Matizable | Partly supported: right direction but wrong size, cherry-picked period, wrong population. |
| `unverifiable` | Sin datos en el INE | INE publishes nothing that can settle it. |

## What "exact source" means

Every citation carries the INE **series code**, the **period**, the **value** (with unit and
scale), the **raw API URL** that returned it (`DATOS_SERIE/...`) and the **INEbase URL** of the
table, so a reader can open INE and see the same number.

## Quick start

Pick one path. Both serve <http://localhost:8787>, on your machine only.

**Docker** (needs only Docker with Compose; the image includes the INE MCP server):

```sh
git clone https://github.com/iDiagoValeta/jovellanos.git
cd jovellanos
cp .env.example .env          # then set MODEL_API_KEY, or point MODEL_BASE_URL at a local model
docker compose up --build     # http://localhost:8787, Ctrl-C to stop
```

**Node** (needs Node 24 or newer, [pnpm](https://pnpm.io/installation) and
[uv](https://docs.astral.sh/uv/getting-started/installation/)):

```sh
git clone https://github.com/iDiagoValeta/jovellanos.git
cd jovellanos
cp .env.example .env          # then set MODEL_API_KEY, or point MODEL_BASE_URL at a local model
pnpm install && pnpm build && pnpm start
```

To try it without any key or network, run the offline demo (a scripted model and recorded INE
data, always the same answer): `JOVELLANOS_OFFLINE=1 pnpm start`, or put `JOVELLANOS_OFFLINE=1`
in `.env` before `docker compose up --build`.

`pnpm preflight` checks Node, pnpm, uv, the model endpoint and the INE API, and says what is
missing. Details, troubleshooting and the Docker sandbox: [docs/running.md](docs/running.md).

## Which model

| Option | In `.env` | Notes |
| --- | --- | --- |
| DeepSeek (default) | `MODEL_API_KEY=<your key>` | Recommended: the prompts were tuned and evaluated on `deepseek-flash`. About 0.01 USD and half a minute per verification (held-out evaluation, 2026-11-28). |
| Any OpenAI-compatible provider | `MODEL_BASE_URL`, `MODEL_NAME`, `MODEL_API_KEY` and its `MODEL_USD_PER_M_*` prices | Must support tool calls. Not tested. |
| A local model (Ollama, LM Studio, llama.cpp) | `MODEL_BASE_URL=http://localhost:11434/v1`, `MODEL_NAME=<model>`, no key | Free and private, but needs a GPU and small models are far weaker; see [Local models](docs/running.md#local-models). |

A daily cap on estimated spend (`MAX_USD_PER_DAY`, default 5 USD), a cap on verifications per
day and a token cap per verification protect your credit. The full list of settings is in
[docs/architecture.md](docs/architecture.md#configuration); `.env.example` is the commented
template.

## Privacy: what leaves your machine

- The text of each claim, with what the agent reads from INE, goes to the model endpoint you
  configured: DeepSeek's servers (outside the EU) by default, nothing with a local model.
- The INE APIs are queried to investigate and to check every figure.
- Nothing else: no telemetry, no analytics, no accounts. The server listens on `127.0.0.1` only,
  refuses requests addressed to other host names, and keeps claims and dictámenes in a local
  SQLite file readable by you only.

## Quality checks

| Command | What it runs |
| --- | --- |
| `pnpm check` | Lint and format, docs check, typecheck and unit and integration tests. |
| `pnpm test:coverage` | Tests with coverage floors on the domain, application, adapters and the reader's store, API client and map arithmetic. |
| `pnpm test:mutation` | Switches each notary check off in turn and requires a test to fail. |
| `pnpm test:e2e` | Builds and drives the real app with Playwright, offline. |
| `pnpm eval` | Live evaluation against INE ground truth (costs tokens). |
| `pnpm bench:graphs` | Graph bench: real runs whose investigation maps are checked structurally and in a browser ([docs/bench.md](docs/bench.md)). |

## Evaluation

`pnpm eval` runs claims with a hand-verified answer through the real system; `pnpm eval --set
holdout` runs the held-out set that was never used for tuning. Details and how to add a claim:
[docs/evaluation.md](docs/evaluation.md).

Latest results, 2026-11-28 (`deepseek-flash`, reasoning effort `low`, one run per claim):

| Set | Exact match with the expected verdict | Report |
| --- | --- | --- |
| Held-out (38 claims) | 34/38 | [report](eval/reports/2026-11-28-holdout.md) |
| Tuning (16 claims) | 15/16 | [report](eval/reports/2026-11-28-tuning.md) |

One run per claim is a small sample; read these as evidence, not a guarantee.

## Limits

- **A local tool, not a service.** There is no login: the server is meant to be reachable from
  your machine only. Exposing it (`HOST=0.0.0.0`) lets anyone who reaches it spend your credit.
- **Local models need a GPU.** The notary keeps a weak model from publishing a wrong figure, but
  on a laptop CPU the two models tried did not finish a single verification; see
  [docs/running.md](docs/running.md#what-a-local-model-did-here).
- **INE only.** Claims INE does not publish data on are `unverifiable`. Crime is the usual case:
  INE publishes convictions, not offences known to the police, which belong to the Ministry of
  the Interior.
- **Grounding is partial.** The notary reads figures in Spanish formats and common number words,
  but not fractions ("un tercio") or verbs of proportion ("se duplicó"), and it does not tell
  percent from percentage points. The full list is in
  [docs/architecture.md](docs/architecture.md#numeric-grounding-rules-and-known-limits).
- **The model may need a repair round.** When the notary objects, the model gets one chance to
  fix the draft; if it fails, the verdict is downgraded to `unverifiable`.
- **Latest means latest published.** A claim about "the last quarter" is judged on the newest
  period INE has published when the verification runs.

## Data source and attribution

All statistics come from INE ([ine.es](https://www.ine.es)). INE's
[legal notice](https://www.ine.es/dyngs/AYU/index.htm?cid=125) allows reuse of its statistical
information, commercial or not, on condition that the source is cited ("Fuente: Sitio web del INE:
www.ine.es", or "Elaboración propia con datos extraídos del sitio web del INE" for processed
data), that the date of the last update is stated where the original shows it, and that the reuse
does not suggest INE takes part in or endorses it. Jovellanos is not an INE product.

Exploration uses the official INE MCP server, [es-ine/mcp](https://github.com/es-ine/mcp)
(EUPL-1.2), unmodified and as a separate process; the Docker image includes it. The web app
serves the Oswald, EB Garamond and IBM Plex Mono fonts (SIL Open Font License 1.1). Full
third-party notices are in [NOTICE](NOTICE).

The illustration on the home page is a cut-out of *Rechtvaardigheid (Justitia)*, an engraving by
Jacob Matham after Hendrick Goltzius, 1597, Rijksmuseum (object number RP-P-OB-27.124), taken from
[Wikimedia Commons](https://commons.wikimedia.org/) and in the public domain (CC0). One cord of the
left-hand pan, which ran past the edge of the scanned print, was restored digitally from the
engraving's own lines.

## Documentation

[docs/README.md](docs/README.md) indexes the architecture, running, evaluation and decision
records. To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md); the rules for contributors and
agents are in [AGENTS.md](AGENTS.md).

## Licence

[MIT](LICENSE), Copyright (c) 2026 Ignacio Diago Valeta. Third-party components keep their own
licences ([NOTICE](NOTICE)).
