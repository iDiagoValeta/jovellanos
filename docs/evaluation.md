# Evaluation

The evaluation asks one question: when a real claim goes through the real system, does the
verdict match what INE data says? It runs the whole composition (the model, the INE MCP server,
the raw INE API and the notary) against claims whose answer was established by hand, and it
costs real tokens (with DeepSeek, about $0.17 for the tuning set and $0.38 for the held-out set).

```sh
pnpm eval                          # tuning set, eval/claims.json
pnpm eval --set holdout            # held-out set, eval/holdout.json
pnpm eval --truth-only             # re-check the ground truth only: no model calls, no cost
```

It needs a model endpoint (`MODEL_*`, read from `.env`; the key is never printed), network access
and `uv`. The reports and their costs are for DeepSeek, the default. The runs
use an in-memory repository, so nothing is written to the real database.

| Flag | Effect |
| --- | --- |
| `--set tuning\|holdout` | Which claim file to run (default `tuning`). |
| `--repeat N` | Run every claim N times, at most 5, to see the spread between runs. |
| `--only a,b` | Run the listed claim ids only. No report is saved. |
| `--parallel N` | N runs at a time, at most 5. Timings then include contention. |
| `--max-usd X` | Stop starting runs once the estimated spend passes X (default 3). |
| `--trace [DIR]` | Write each run's conversation (default `eval/traces/`, git-ignored). |
| `--no-truth` | Skip the ground-truth re-check. |

## Two sets, two purposes

- **Tuning set** (`eval/claims.json`): the prompts and the loop were developed against it.
  Use it to find and fix failures. Its score says nothing about generalisation.
- **Held-out set** (`eval/holdout.json`): never used to tune. Run it to estimate how the system
  behaves on claims it has not been shaped for, and **do not edit prompts after reading its
  results**. When a held-out claim exposes a real defect, fix the cause, then add a new
  held-out claim instead of re-using the exposed one as evidence of improvement.

Reports land in `eval/reports/<date>-<set>.md`, one per full run of a set.

## Ground truth

Before spending any tokens the harness re-checks every claim against the raw INE API (a plain
`fetch`, independent of the ledger under test). It fails with exit code 2 when:

- an evidence value or period changed, or INE no longer publishes it;
- a series name no longer contains its `nameIncludes` keywords (accent-insensitive);
- a series listed in `latest` has a newer period than the one recorded (the claim depends on
  "the latest data" and the expectation moved);
- the `predicate` over the evidence gives a verdict other than `expected` or `acceptable`.

A stale expectation is reported instead of silently skewing the score. Exit code 3 means the
`--max-usd` budget was exceeded and the remaining runs were not started.

## Metrics

| Metric | Definition |
| --- | --- |
| Exact match (headline) | The published verdict equals `expected`. |
| Expected or acceptable | The verdict is `expected` or one of `acceptable`. |
| Notary-clean | The published dictamen carries no unresolved objection (it was not downgraded). |
| Clean on the first draft | Notary-clean and no repair round was needed. |
| Non-`unverifiable` drafts that ended clean | Of the drafts that asserted a verdict, how many survived the notary. |
| Prose with voseo | Dictámenes whose text uses voseo forms (matched on Unicode word boundaries; the report lists the word found); the project writes tuteo. |
| Prose with English words | Dictámenes whose text contains a denylisted English word (claim, draft, notary, series code, ledger). |
| Verdict label inside the headline | Clean dictámenes whose headline contains a verdict label; the reader sees the verdict next to the headline. |
| Duration, tool steps, tokens, cost | Medians and totals; cost uses DeepSeek's published rates, recorded in `eval/run.ts`. |

Exact match is the headline because a plausible-looking wrong verdict is the failure that
matters. Notary-clean is reported separately: a downgrade to `unverifiable` is honest but
counts as a miss.

## Latest results (2026-11-28, `deepseek-flash`, effort `low`, one run per claim)

| Set | Claims | Exact match | Notary-clean | Report |
| --- | --- | --- | --- | --- |
| Tuning | 16 | 15/16 (94 %) | 16/16 | [report](../eval/reports/2026-11-28-tuning.md) |
| Held-out | 38 | 34/38 (89 %) | 38/38 | [report](../eval/reports/2026-11-28-holdout.md) |

One run per claim is a small sample: treat the held-out result as evidence, not a guarantee.

## Adding a claim

Add an object to the `claims` array of `eval/claims.json` or `eval/holdout.json`:

```json
{
  "id": "paro-supera-10",
  "topic": "unemployment",
  "claim": "La tasa de paro en España es superior al 10%.",
  "expected": "justified",
  "acceptable": ["misleading"],
  "rationale": "EPA unemployment rate, national total, latest quarter 2026T3 = 10,18 %.",
  "evidence": [
    { "seriesCode": "EPA452434", "period": "2026T3", "value": 10.18,
      "nameIncludes": ["tasa de paro", "total nacional"] }
  ],
  "latest": [0],
  "predicate": { "expr": "e[0] > 10", "whenTrue": "justified", "whenFalse": "unjustified" }
}
```

1. Find the series on INEbase and fetch it yourself from
   `https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/<code>?nult=100&det=2`. Never take the
   value from a model's answer.
2. `expected` is the one verdict you defend; `acceptable` lists defensible alternatives
   (optional). Claims INE cannot settle are `unverifiable`.
3. `evidence` lists every observation the truth depends on; `evidence[i]` is `e[i]` in
   `predicate.expr`. `predicate` is optional but recommended: it derives the verdict from the
   values, so a data revision flags the claim instead of drifting. It is trusted repository
   input, evaluated as JavaScript.
4. `latest` lists evidence indexes that must be the newest period INE publishes.
5. Update the top-level `checkedAt` to today, run `pnpm eval --truth-only`, then run the new claim with
   `pnpm eval --set <set> --only <id>`.
6. A claim added after a tuning round belongs in the held-out set.
