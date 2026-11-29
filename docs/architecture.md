# Architecture

Jovellanos is a fact-checking desk for claims about Spain. A reasoning agent investigates a claim
against the official statistics of INE (Instituto Nacional de Estadística) and issues a
*dictamen*: a verdict plus every figure it relied on, each one traced to an exact INE series,
period and value. A deterministic notary re-fetches every cited figure from the raw INE API
before the dictamen is published, so a verdict can never rest on a number the agent invented
or misread.

## Principles

1. **No figure without a source.** Every number shown to the reader is either an INE
   observation (series code + period + value) or a computation over such observations.
2. **Two independent paths.** The agent explores INE through the official INE MCP server
   (`es-ine/mcp`). The notary verifies through the raw INE JSON API. A citation is valid only
   when both agree.
3. **Honest abstention.** When INE does not publish data that can settle the claim, the verdict
   is `unverifiable`, never a guess.
4. **Hexagonal core.** Domain and application code import no framework, SDK, HTTP client,
   database or environment variable. Adapters implement ports; only the composition root
   wires them.

## Verdicts

| Value | Reader label (es-ES) | Meaning |
| --- | --- | --- |
| `justified` | Justificada | INE data supports the claim as stated. |
| `unjustified` | Injustificada | INE data contradicts the claim. |
| `misleading` | Matizable | Partly supported: right direction but wrong size, cherry-picked period, wrong population, etc. |
| `unverifiable` | Sin datos en el INE | INE publishes nothing that can settle it (for example, crime rates: INE only publishes convictions; offences known to police belong to the Ministry of the Interior). |

## Flow of one verification

```text
claim ──► VerifyClaim (application)
            │ 1. investigation loop (bounded steps)
            │      ReasoningModel ◄──► ResearchToolbox (INE MCP tools + calculator)
            │      every observation seen is recorded in the case file
            │ 2. draft dictamen (structured JSON from the model)
            │ 3. Notary (domain) + StatisticsLedger (raw INE API)
            │      a. provenance: each cited series appeared in the case file
            │      b. fidelity: value re-fetched from DATOS_SERIE equals the cited value
            │      c. arithmetic: each computation is recomputed in the domain (the model's value is
            │         accepted when it is the exact one rounded to the decimals it shows; the
            │         published value is always the exact recomputation); a difference or percent
            │         change of one series over time must take the earlier period first
            │      d. numeric grounding: every number in headline and reasoning matches a citation
            │         value or computation result (Spanish formats, rounding and "millones/miles"
            │         aware; years, period labels, ordinals and [c1]/[k1] refs are ignored)
            │      e. completeness: justified/unjustified/misleading needs at least one citation
            │ 4. objections? one repair round with the model, then re-notarise
            │      still failing → verdict downgraded to `unverifiable` with the objections listed,
            │      generic headline and reasoning, only ledger-verified citations kept
            │ 5. persist and publish
            ▼
         Dictamen (id, claim, verdict, headline, reasoning, citations[], computations[], caveats[],
                  trail[], objections[], model, createdAt, durationMs)
```

Progress events are emitted at each step so the reader watches the investigation live.

## Trace map

The reader draws the agent's path through INE as a transit map that grows live. A `trail` event
carries `TrailStep.nodes`: the `TraceNode`s first discovered in that step (each id once per
dictamen). The full trail, nodes included, is persisted in `Dictamen.trail`, so a permalink redraws
the same map.

| Kind | Id | Label | Parents |
| --- | --- | --- | --- |
| `operation` | `op:<Codigo>` (`op:EPA`); `op:<Id>` when only a data result named it | operation name (step 1, or the data result) | none |
| `table` | `table:<Id>` | table name (step 2 list) | the operation it was listed under, else the one its data result names |
| `variable` | `var:<tableId>:<valueId>` | `<Variable>: <Valor>` (steps 3 and 4) | the table |
| `series` | `series:<COD>` | series name (step 5) | the table, plus the chosen variables whose value appears in the series name |
| `observation` | `obs:<COD>@<period>` | the period | the series; carries `value`, `unit`, `scale`, `period` |
| `calculation` | `calc:<n>` | "Diferencia", "Variación porcentual", ... | the observations that were its inputs |

Nodes come only from INE tool results (the `ine-mcp` adapter keeps per-session state, one session per
run, and reports `ToolOutcome.nodes`) and from the built-in `calcular`, never from model text. The
model's tool arguments only choose which returned items become nodes: an operation of the step 1
results when the agent asks for its tables (step 2; the toolbox's `announce` lets the `tool_call` step
carry it, so it is drawn before the often slow result), a table when its groups or data are requested,
a value when it is used as a `tv` filter in step 5 (only values INE listed in step 4), then the series
and observations of the data. A table INE did not list under a known operation (the agent opened it
directly, or INE refused the tables step) is drawn only with its data, whose result names its
operation (`source.operation`), so every line starts at an operation.

- **Variable to series edges** use an exact, normalised match of the value name against a segment of
  the series name split on `. ` ("Total" does not link to "Total Nacional"). The first appearance of a
  series wins: seen again with other variables, it keeps the parents it was drawn with.
- **Calculations** appear only when at least one input matches exactly one observation of the case
  file that is already on the map; a calculation with no such parent is not drawn, so the map stays
  INE-only and connected. The calculator only sees numbers, so these live parents are a guess by
  value: an input whose value appears more than once is left out. The finished map does not use
  them (see "Calculations of a finished map").
- **Caps** (the case file stays complete; only the drawing is capped): at most 12 series per data
  step, at most 16 observations per series, and 150 nodes per dictamen. `VerifyClaim` also keeps each
  id once and drops any node whose parents are not on the map.
- **Cited figures** are only known at the end, so a cap may have left one out. After the last
  notarisation `VerifyClaim` adds a final `note` step with the published citations that are not on the
  map yet, built from the case file (what an INE tool returned) and outside the node cap: the
  observation, and its series when the series is missing but its table is on the map.
- **Citations and verdict** are not nodes the core emits: the web maps each `citations[]` entry to
  `obs:<observation.seriesCode>@<observation.period>` and draws the verdict as the final station from
  `dictamen.verdict`. The notary events carry no node ids.
- **Calculations of a finished map** are the dictamen's `computations[]` (the ones the notary
  recomputed), each fed by exactly its cited inputs; the `calc:<n>` nodes only draw the live map.
  A live calculation with the same operation and value (or its opposite) lends its id to the
  computation, so the station stays in place; the other calculator calls are dropped with the
  verdict.

The offline demo emits the same node sequence as the adapter for the recorded flow (a test compares
them).

## Layout

```text
src/
  domain/                 entities, value objects, pure services (Notary, computations)
  application/
    ports/                interfaces the core needs (driven) and offers (driving)
    verify-claim.ts       the use case (run registry with event replay, abort and timeout)
    prompts.ts            system, draft and repair prompts (plain strings)
    draft-parser.ts       hand-written validation of the model's draft JSON
    calculator.ts         built-in `calcular` tool over the domain computations
  adapters/
    driving/http/         Hono app: REST + Server-Sent Events, serves the built web
    driven/ine-mcp/       ResearchToolbox over the official INE MCP server (stdio)
    driven/ine-api/       StatisticsLedger over the raw INE JSON API
    driven/openai-compatible/  ReasoningModel over any OpenAI-compatible chat + tools endpoint
    driven/sqlite/        DictamenRepository over node:sqlite
    driven/memory/        in-memory doubles of every driven port (tests and offline demo)
  composition/            the only place that reads env and instantiates adapters
web/                      reader interface (Vite, vanilla TypeScript, no UI framework)
```

Dependency rule: `domain` imports nothing outside itself; `application` imports only `domain`;
adapters import `application`/`domain` plus their technology; `composition` imports everything.

## Ports

Defined in `src/application/ports/`. Summary:

| Port | Direction | Purpose |
| --- | --- | --- |
| `VerifyClaimPort` | driving | Start a verification, subscribe to its events, read dictámenes. |
| `ReasoningModel` | driven | One chat turn with tool definitions; returns text and/or tool calls. |
| `ResearchToolboxFactory` | driven | `open()` returns a `ResearchToolbox`. A toolbox is stateful (the INE MCP server enforces step order per session), so each verification opens its own and closes it when the investigation ends. |
| `ResearchToolbox` | driven | Lists tools and executes a tool call; returns text for the model plus the observations and map nodes it contained; optionally `announce`s the nodes a call is about to use that earlier results named. |
| `StatisticsLedger` | driven | Fetches one observation from the raw INE API. `lookup({ seriesCode, period, date?, tableId? })`: the raw API is queried by date, which the application takes from the model's citation or from the case file; `tableId` (case file) builds the INEbase table link. `history(seriesCode, n)`: last `n` observations, oldest first, for charts. |
| `DictamenRepository` | driven | Saves and reads dictámenes. |
| `Clock`, `IdGenerator` | driven | Time and identifiers, injectable for tests. |
| `Logger` | driven | Receives internal failure details. Clients only ever get a generic Spanish message in `error` events; the cause goes here. |

## Chart history

`Citation.series` holds the last 16 observations of the cited series (`{ period, date, value }`,
oldest first) so the web can draw a line chart. It comes from `StatisticsLedger.history`
(`DATOS_SERIE/{COD}?nult=16`), is attached only to citations the notary verified, and is best
effort: if the fetch fails the dictamen is published without it. The points are raw API data, as
trustworthy as the cited one, but they are not themselves notarised and no text may rely on them.

## Adapters in brief

- `ine-mcp`: one stdio session per run (`INE_MCP_COMMAND` split into command + args; the child gets
  the SDK's safe default environment, without the key; the image adds a Landlock sandbox). Results are compacted and capped
  at 12 000 characters for the model; every observation is still recorded (period = year + INE period
  name: `2026T3`, `2025M10`, `2025S1`, annual = `2011`; a period INE names by its start date, like the
  quarters of the Estadística Continua de Población, "1 de octubre de", gets the label the raw API gives
  it when queried by date, `2026T4`, when its code and start month agree with one frequency across the
  series, else INE's wording, "1 de octubre de 2026"; the flat `T3_Periodo` the server sends with
  `det=0` is read like `Periodo.Nombre`, and a point with no period name is labelled by its table's
  periodicity from the tables step, else by the start months of its series). A refused step (`error` in the result) becomes
  an error outcome. Server start failure fails the run with an `error` event.
- `ine-api`: `DATOS_SERIE/{COD}?date=YYYYMMDD&det=2`. Without a citation date it is derived from the period label (`2026`, `2026T3`, `2026M10`, `2026S2`); only labels that do not map to a date fall back to scanning `nult=100`. `det=2`
  carries name, unit, scale and INE's own period label, so no separate `SERIE` call is made. The series
  code is validated (`[A-Za-z0-9_]`, 1 to 40 characters) before it reaches a URL. 10 s timeout, one retry on 5xx or network
  failure; 404, an unparseable body or a persistent 5xx (INE answers unknown series with an HTML 500)
  mean "no data"; an unreachable API throws.
- `openai-compatible`: `POST {MODEL_BASE_URL}/chat/completions` with `fetch`: tools, `response_format:
  json_object` on the draft turn, `reasoning_effort` only when configured, `Authorization` only when
  a key is set. 60 s per attempt, three retries with backoff on 429, 5xx and network failures;
  errors never carry the key. Reads cached input from DeepSeek's `prompt_cache_hit_tokens` or the
  OpenAI `prompt_tokens_details.cached_tokens`.
- `sqlite`: `node:sqlite`, table `dictamenes (id, created_at, verdict, json)`. The composition
  creates the file (and its folder) readable by the owner only before SQLite opens it.
- `http`: wrapped by `localOnly` (`local-only.ts`): a request whose `Host` is not `localhost`,
  `127.0.0.1` or `[::1]` (any port) or one of `ALLOWED_HOSTS` gets `421`, which defeats DNS
  rebinding; a request other than `GET`/`HEAD`/`OPTIONS` whose `Origin` is another origin, or whose
  `Sec-Fetch-Site` is not `same-origin`/`none`, gets `403`. Clients that send neither (curl,
  scripts) pass. No HSTS header (a localhost app must not pin localhost to HTTPS). Then: `POST` requires `application/json` (415), claim validated with zod; 4 KiB body limit;
  10 verifications per 10 minutes per client (429 + `Retry-After`); 503 when 4 runs are already in
  progress (that request does not spend a rate-limit slot); at most 4 open event streams per client and
  200 in total (429/503); a failed write ends the stream; no stack traces to clients; strict CSP
  (`'self'` for scripts and connections; styles and fonts `'self'` (fonts are self-hosted); images `'self'` and `data:`; `frame-ancestors`
  and `object-src` none; no `unsafe-inline`), so the web app must not use inline scripts or styles;
  serves `web/dist` with SPA fallback (`/`, `/d/:id`, `/c/:id`, `/aviso`).
- Shutdown (SIGINT/SIGTERM): runs are aborted and their investigations awaited, so MCP sessions (child
  processes) are closed before exit; the server closes, the database closes; a 10 s timer forces exit.
- Limits in the core: a draft may cite at most 12 figures and 12 computations (a bigger one goes back to
  the model with a retry message); at most 4 requests to the raw INE API in flight per verification.

## Lifecycle

`VerifyClaim` keeps runs in memory with event replay; a run is bounded by `maxSteps`, a deadline
(default 5 min, raced against the abort signal so a hung adapter still ends it) and at most 4
concurrent runs (`TooManyRunsError`). `subscribe` for an id that is not in memory is answered from
the repository (a replayed `final`) or with a single `error` event.

## Observations and scale

`Observation.scale` is the scale INE attaches to a value, trimmed (`""`, `"Miles"`, `"Millones"`).
A value of 3500 with scale `"Miles"` is 3.5 million; the notary accepts "3,5 millones" or
"3.500 miles" for it. Computations operate on the values as INE publishes them (unscaled), so
operands of one computation should share unit and scale.

## Numeric grounding: rules and known limits

Every reader-facing string the model writes (headline, reasoning, caveats, citation notes,
computation labels) is checked. A figure is grounded when it matches a citation value, a
computation result or a figure quoted from the claim, within the rounding it shows. Rules:
a scaled mention ("3,5 millones", "3,5M") is compared scaled only; "3.500" is 3500; an explicit
minus needs a negative value, an unsigned mention may match a magnitude; a figure the text
presents as a change, with a rise or fall word at most five words before it ("subió 0,31", "una
caída de 2 puntos"), keeps that direction: a rise never matches a negative value and a fall never
matches a positive difference or percent change, unless the words in between give the sign
("crecimiento negativo de"); a numeral that cannot be read ("1,234,567") fails closed. A bare year without year context ("Nacimientos 2025") is grounded
when it is the year of the period of a cited observation (from the ledger or case file: `2026T3`
and `2026M10` give 2026, `2025` gives 2025) or appears in the claim; with a unit or scale next to
it ("2000 euros") it is an ordinary figure and needs a matching value. Exempt: years with year context, period labels, ordinals, dates,
series codes, refs, age bands, durations ("12 meses") and "base 100". Number words covered: un/dos
.. veinte + mil/millón/millones, "medio millón", "mitad", "doble", "triple".

Known limits: fractions ("un tercio") and verbs of proportion ("se duplicó") are not read;
percent and percentage points are not told apart; a duration or age is never checked; a fall word
before a positive citation value is accepted, because a level ("bajó hasta el 9,87 %") cannot be
told from a positive change that INE publishes as a series. On
downgrade, model caveats and citation notes that are not grounded are dropped.

## Agent tools

Besides the tools of the research toolbox, the application offers `calcular` (difference,
percent_change, ratio, sum, mean) so the model never does arithmetic itself. Its operations are
the domain computations: difference = b - a, percent_change = (b - a) / a * 100, ratio = a / b.

## Conversation

A reader can keep talking about a topic. A conversation (thread) continues one published dictamen
with follow-up turns. It is its own entity: `POST /api/threads` gives it a random id and the web shows
it at `/c/:id`, while the dictamen stays an immutable record at `/d/:id` (anyone with that link sees
it unchanged; continuing it opens a new thread for that reader). Threads live on the machine that
runs Jovellanos, like everything else: there are no accounts, so anyone who can open a thread's
address there can read and continue it; nothing more is built for authorship or moderation. The use
case is `Converse` (`src/application/converse.ts`, driving port `ConversationPort`); it runs each
turn in the background with event replay, like `VerifyClaim`.

```text
message ──► Converse
              1. classify: the model answers {"intent", "claim", "multiple"} as JSON (json mode,
                 schema checked by hand: exactly those keys, intent one of three, claim 5 to 300
                 chars for verify; one retry with the reason), then `decideIntent`:
                 a. a hypothesis ("si el paro bajara al 9 %…") → discuss, even with figures
                 b. a statistic the thread has not verified ("el paro juvenil es del 40 %") →
                    verify, with the model's claim made positive ("¿No es verdad que X?" checks X)
                 c. a value judgement without such a statistic ("¿es cierto que se vive peor?",
                    "¿es preocupante?") → discuss: a verification could only call it unverifiable
                 d. otherwise the model's answer; with none, discuss
                 "multiple": the message asked two things; one is answered and the reader is told
                 to ask the other separately
              2a. discuss: no tools. Dictámenes the notary downgraded are left out of what the
                  model reads and each gets a fixed notice; if none made a ruling, a fixed reply
                  and no model request. Then thread grounding (below) → one repair round listing
                  each problem (and the reference a listed figure lacks) → still failing: one
                  figure-free reply in a fresh request (what the verified figures show, by their
                  references only; what they do not measure; which INE data could help), checked
                  by the same grounding plus "no number of any kind" → still failing: the fixed
                  refusal replaces the whole reply
              2b. verify: the driving adapter's per-client caps (`admit`), then VerifyClaim.start
                  with the claim; its dictamen joins the thread
              2c. out_of_scope: a fixed reply saying what Jovellanos can and cannot do
              3. the turn is saved (a verify turn with its dictamen id) and published
```

- **Thread figures.** `threadFigures` (domain) numbers the figures of the thread's dictámenes that
  made a ruling, first dictamen first: citations as `c1`, `c2`… and computations as `k1`, `k2`…
  across dictámenes. A downgraded dictamen is left out whole (`isDowngraded`), even the citations
  the ledger confirmed, so a reply never settles what the notary refused to settle. The digest lists
  INE values as published and computations to two decimals, as the dictamen shows them. The turn
  stores a snapshot of the cited sources (observation, links, the claim of the dictamen that verified
  it) and calculations, so the reader sees `[1]`, `[A]` linked to them, as in a dictamen.
- **Thread grounding.** `groundInThread` (domain) is stricter than the notary's grounding of a
  dictamen, which it does not change (it only reuses `matches`):
  1. every figure carries its reference right after it, before any other figure and in the same
     sentence, and matches **that** reference's value within the rounding it shows (Spanish formats,
     INE scale, sign and rise/fall direction); a claim's threshold ("25 %" beside 24,87) or another
     figure's reference ("10,18 [c2]") fails;
  2. a figure next to "euros" or "%" needs a reference in that unit (a percent change counts as %;
     a percent change or ratio of euro amounts is not in euros);
  3. quantities in words are refused: "por ciento", "de cada", "y medio", "un tercio", a spelled
     number before a quantity noun ("dos millones de parados"); counts of things ("dos indicadores")
     are not caught;
  4. every year named, with or without "en"/"desde", is the year of a verified period.
  A rate's denominator ("por cada mil defunciones", "por 1.000 habitantes", "por cada 100.000
  habitantes") is part of the unit, neither a figure nor a quantity in words, but only when a
  verified figure of the thread is published in that unit (its INE unit or series name has the same
  denominator); otherwise it is checked like any other number. A figure-free reply must also hold no
  number at all: no digits (even a verified figure with its reference), no number word ("mil",
  "la mitad") and no vague quantity ("miles", "decenas", "cero"); verified years are allowed.
  Figures of the claims or of the reader's message are not verified figures. `pnpm test:mutation`
  holds a mutant for each rule.
- **Discuss replies** answer interpretation and opinion questions without new data: what the
  verified figures support, what they do not, which other indicators would matter (named, never with
  a figure, level, trend or record), that INE does not measure "living better" directly, balance and
  no partisan view on contested questions. The web labels them "Razonamiento sobre datos ya
  comprobados" and shows no verdict mark.
- **Limits.** One turn at a time per thread; no message while the dictamen or a verification a turn
  started is running; 20 follow-ups per thread; 8 turns in progress in total; 90 s per turn; 80 000
  model tokens per turn. Every model request of a turn is charged to the daily spend cap
  (`MAX_USD_PER_DAY`, also checked when a message is accepted); turns do not count towards
  `MAX_RUNS_PER_DAY`, but a verify turn's verification does, like any other. The HTTP adapter adds 20
  messages per 10 minutes and 300 per rolling day per client (new threads included), so a loop cannot
  drain the daily spend.
- **Persistence.** `ThreadRepository` (driven port; `MemoryThreadRepository` double, contract in
  `test/contracts/`): `sqlite` adds tables `threads (id, dictamen_id, created_at)` and `thread_turns
  (id, thread_id, seq, created_at, intent, dictamen_id, json)` with `UNIQUE (thread_id, seq)` to the
  same database file (own connection, WAL). Only finished turns are stored; a failed turn is not.
- **Web.** On `/d/:id` the composer and "Continuar la conversación" open this reader's thread (or
  return to the one this browser already started for that dictamen) and go to `/c/:id`; the history
  entry of the dictamen then opens the thread. Verify turns render as a dictamen (live trail,
  verdict, their own map in the side panel).
- **Privacy.** A follow-up is handled like a claim: its text goes to the configured model and is
  stored with the thread on this machine; `/aviso` says so.

### Turn events

| `type` | Payload | Emitted |
| --- | --- | --- |
| `started` | `id` (turn), `threadId`, `question`, `at` | When the turn begins. |
| `classified` | `id`, `intent` (`discuss`, `verify`, `out_of_scope`), `claim` (verify), `at` | After classification. |
| `checking` | `id`, `ok`, `summary`, `at` | Discuss: after each grounding check of the reply, the figure-free one included. |
| `final` | `id`, `turn` | The stored turn; for verify, as soon as its verification has started (follow it on `/api/dictamenes/:dictamenId/events`). Ends the stream. |
| `error` | `id`, `message`, `at` | The turn failed or was refused; Spanish message. Ends the stream. |

## HTTP API

| Method | Path | Result |
| --- | --- | --- |
| `POST` | `/api/dictamenes` | Body `{ "claim": string }` (5 to 500 chars after trimming). `202 { "id" }`. `400` invalid body or claim length, `413` body over 4 KiB, `415` not `application/json`, `429` (`Retry-After`, body `{ "error", "retryAfterSeconds" }`, Spanish message) when a limit is spent: one running verification per client and two per network; 10 per 10 minutes per client; per rolling 24 hours `MAX_RUNS_PER_IP_PER_DAY` per client, `MAX_RUNS_PER_PREFIX_PER_DAY` per network, and `MAX_RUNS_PER_DAY` verifications or `MAX_USD_PER_DAY` of estimated spend in total. A client is an IPv4 address or IPv6 /64, a network an IPv4 /24 or IPv6 /48. A refused request spends no slot of any limit. `503` four runs already in progress (`Retry-After`; spends no slot). |
| `GET` | `/api/dictamenes/:id/events` | SSE stream of `ProgressEvent`; ends after `final` or `error`. Default `message` events, one JSON `ProgressEvent` per `data:` line, plus `: ping` comments every 15 s. Every connection (including reconnects) first replays all past events. `429` too many streams for the client, `503` too many streams in total. |
| `GET` | `/api/dictamenes/:id` | `200 Dictamen`, `202 { "status": "running" }`, `410 { "status": "failed", "claim", "error" }` for a run that ended without a dictamen (the Spanish message of its `error` event; known while its events are kept in memory, so not after a restart) or `404`. `429` (`Retry-After`) after 30 unknown ids in 10 minutes from one client, to slow down guessing (ids are 32 random hex characters; older 12-character ones stay valid). |
| `POST` | `/api/threads` | Body `{ "dictamenId": string }`. `201 { "id" }`: a new conversation continuing that published dictamen. `400` invalid body, `404` no such dictamen (counts towards the guessing limit of `GET /api/dictamenes/:id`), `409` the dictamen is still running, `413`, `415`, `429` the message limits below. |
| `POST` | `/api/threads/:id/messages` | A follow-up of conversation `:id`. Body `{ "text": string }` (3 to 500 chars after trimming). `202 { "turnId" }`. `400` invalid body or length, `404` no such conversation (counts towards the guessing limit), `409` the conversation is busy (its dictamen, a turn or a verification a turn started is still running) or has 20 follow-ups, `413` over 4 KiB, `415` not `application/json`, `429` (`Retry-After`) one running verification or turn per client and two per network (shared with `POST /api/dictamenes`), 20 messages per 10 minutes or 300 per rolling day per client (new conversations included), or the daily spend cap, `503` 8 turns already in progress. A turn that becomes a verification also spends the client's verification limits; if one refuses, the turn ends with an `error` event carrying that message. A refused request spends no slot. |
| `GET` | `/api/threads/:id/turns/:turnId/events` | SSE stream of `TurnEvent`s, like the dictamen stream (replay first, `: ping`, ends after `final` or `error`, same stream caps). `404` when the turn belongs to another conversation; an unknown turn gets a single `error` event. |
| `GET` | `/api/threads/:id` | `200 { id, dictamenId, root, turns, pending }`: the dictamen it continues, the follow-ups in order (a verify turn carries `dictamen` and `dictamenState`: `done`, `running` or `missing`) and the turn being answered (`{ id, question }` or null). `404` otherwise; unknown ids count towards the same guessing limit as `GET /api/dictamenes/:id`. |
| `GET` | `/api/health` | `200 { "status": "ok" }`. |
| `GET` | `/api/provider` | `200 { "kind": "deepseek" \| "local" \| "offline" }` or `{ "kind": "other", "host" }`: who reads what the reader writes, shown on `/aviso`. The host name of `MODEL_BASE_URL` only, never the key or the full URL. |

Any other `/api/*` path answers `404`; everything else serves the built web app (`/`, `/d/:id`
and `/c/:id` permalinks, `/aviso`). Error bodies are `{ "error": string }` with a Spanish message for the reader.

The web app keeps each reader's history in their own browser (`localStorage`, only if they agree
in the storage notice; in memory otherwise) and sets no cookies; see
[web/README.md](../web/README.md#what-the-browser-stores). The text of each claim goes to the
configured model endpoint (DeepSeek by default; nothing leaves the machine with a local model) to
draft the verdict, and the INE APIs are queried. The server stores claims and their dictámenes in
its local SQLite file and uses the client address only in memory, for the rate limits.

### Progress events

| `type` | Payload | Emitted |
| --- | --- | --- |
| `started` | `id`, `claim`, `at` | When the run begins. |
| `trail` | `id`, `step` (`TrailStep`, with its new `nodes`) | After each investigation step. |
| `drafted` | `id`, `verdict`, `at` | When the model's draft is parsed (again after a repair round). |
| `notary` | `id`, `ref`, `ok`, `summary`, `at` | One per check of a cited figure or computation. |
| `final` | `id`, `dictamen` | The published dictamen; ends the stream. |
| `error` | `id`, `message`, `at` | The run failed; generic Spanish message, cause in the server log. Ends the stream. |

## Configuration

Read by `src/composition/config.ts` from the environment (`pnpm start` and `pnpm dev` load `.env`;
Compose passes it as `env_file`). `.env.example` is the commented template.

| Variable | Default | Use |
| --- | --- | --- |
| `MODEL_BASE_URL` | `https://api.deepseek.com/v1` | OpenAI-compatible Chat Completions endpoint (`/chat/completions` is appended). It must support tool calls. `http` is accepted, but a key is only sent over `https` or to this machine (`localhost`, `127.0.0.1`, `[::1]`, `*.localhost`, `host.docker.internal`). |
| `MODEL_API_KEY` | none | Bearer key. Required on DeepSeek's endpoint unless `JOVELLANOS_OFFLINE=1`; optional elsewhere (a local server needs none). |
| `MODEL_API_KEY_FILE` | unset | File holding the key instead, so it is in no process environment. Setting both is an error. |
| `MODEL_NAME` | `deepseek-flash` on DeepSeek's endpoint | Model id. Required for any other endpoint. |
| `MODEL_REASONING_EFFORT` | `low` on DeepSeek's endpoint, `off` elsewhere | `off` sends no `reasoning_effort`; `minimal`, `low`, `medium`, `high` or `max` are sent as they are (DeepSeek takes `low`, `high`, `max`). |
| `MODEL_USD_PER_M_INPUT` | `0.3` on DeepSeek's endpoint, `0` elsewhere | USD per million uncached input tokens, for the spend estimate. |
| `MODEL_USD_PER_M_CACHED_INPUT` | `0.006` on DeepSeek's endpoint, `0` elsewhere | USD per million cached input tokens. |
| `MODEL_USD_PER_M_OUTPUT` | `1.2` on DeepSeek's endpoint, `0` elsewhere | USD per million output tokens. With a remote provider and no prices set, the server warns at startup that `MAX_USD_PER_DAY` cannot bound the spend. |
| `MODEL_TIMEOUT_SECONDS` | `60` | One model request, per attempt (5 to 300; Node's `fetch` stops waiting for response headers after 300 s anyway); a timeout is retried up to three times. Raise it for a slow local model. |
| `RUN_TIMEOUT_SECONDS` | `300` | Whole-verification deadline (30 to 86400); past it the run ends with an error event. |
| `MAX_USD_PER_DAY` | `5` | Estimated model spend per rolling 24 hours, from the token usage of every request at the prices above. Counted per hour in the database (table `usage_hours`, no client data), so a restart keeps it. Runs already going may finish past it. |
| `MAX_RUNS_PER_DAY` | `200` | Verifications started per rolling 24 hours, stored like the above. |
| `MAX_TOKENS_PER_RUN` | `1000000` | Model tokens (input plus output) one verification may use; past it the run stops with an error event and no verdict. Held-out runs used up to 338 720 and a long exploration can pass 500 000; at DeepSeek's prices, with most input served from its cache, 1 000 000 tokens cost about 0.08 USD. |
| `MAX_AGENT_STEPS` | `24` | Investigation loop bound. |
| `MAX_RUNS_PER_IP_PER_DAY` | unset (off) | Verifications per rolling 24 hours from one client (an IPv4 address or an IPv6 /64). In memory: reset on restart. Only for an instance several people share. |
| `MAX_RUNS_PER_PREFIX_PER_DAY` | unset (off) | Verifications per rolling 24 hours from one network (IPv4 /24 or IPv6 /48). In memory. |
| `HOST` | `127.0.0.1` | Interface the server listens on. Any other value is reachable from the network, with no login; the server warns at startup. The Docker image sets `0.0.0.0` inside the container and Compose publishes the port on `127.0.0.1`. |
| `PORT` | `8787` | HTTP port. |
| `ALLOWED_HOSTS` | unset | Comma-separated host names served besides `localhost`, `127.0.0.1` and `[::1]` (see `localOnly` above). |
| `TRUST_PROXY` | unset | `1` means one trusted reverse proxy (`TRUSTED_PROXY_HOPS=1`). |
| `TRUSTED_PROXY_HOPS` | `1` if `TRUST_PROXY=1`, else `0` | Reverse proxies in front of the server. The client address for rate limits and stream caps is the `X-Forwarded-For` entry that many hops from the right (entries further left are client-controlled and ignored); with `0` the header is never read. |
| `DATABASE_PATH` | `./data/jovellanos.db` | SQLite file. With `JOVELLANOS_OFFLINE=1` and no path, dictámenes are kept in memory. |
| `INE_MCP_COMMAND` | `uvx --from git+https://github.com/es-ine/mcp@814f02bc307bb71631ceb96404156ddbdcb76e4e ine-mcp` | Command that starts the official INE MCP server on stdio, pinned to the commit of tag `v1.0.0`. The Docker image sets its own, built in. |
| `INE_API_BASE_URL` | `https://servicios.ine.es/wstempus/js/ES` | Raw INE JSON API used by the notary. |
| `JOVELLANOS_OFFLINE` | unset | `1` wires the in-memory doubles (scripted model, fixture INE) for demos and e2e tests. |

Earlier names, still read when the new one is unset, so an existing `.env` keeps working:
`DEEPSEEK_API_KEY`, `DEEPSEEK_API_KEY_FILE`, `DEEPSEEK_BASE_URL`, `DEEPSEEK_MODEL`,
`DEEPSEEK_REASONING_EFFORT`, `DEEPSEEK_USD_PER_M_INPUT`, `DEEPSEEK_USD_PER_M_CACHED_INPUT` and
`DEEPSEEK_USD_PER_M_OUTPUT` stand for the `MODEL_*` variable of the same role.

Compose reads two more from `.env`, for itself: `JOVELLANOS_PORT` (host port, default `8787`) and
`INE_MCP_SANDBOX` (`auto` or `required`; see [running.md](running.md#the-ine-mcp-sandbox)).

## Language

Code, docs, commits and PRs are in English. Reader-facing strings in `web/` and the verdict prose
the model writes are in Spanish from Spain (tuteo, never voseo).
