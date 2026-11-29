# Graph bench

The graph bench asks whether the investigation map tells the reader the truth and is legible. It
runs real claims through the real system, keeps every dictamen with its trail nodes and the live
event timeline, then checks the maps twice: structurally (the node contract in
[architecture.md](architecture.md#trace-map) and the graph the web derives from it) and visually
(the built app in a real browser at three sizes and two themes). It does not judge verdicts against
ground truth; that is the [evaluation](evaluation.md).

The bench also runs 13 of the 38 held-out evaluation claims (`source: "eval-holdout"`), because their maps
are as good a test of the drawing as any. Their data and agent findings (notary objections, verdicts,
wording) must never motivate a prompt change, as the evaluation rule says: `check` marks those claims
with `*`, and a report that motivates a prompt change cites only tuning and new claims.

```sh
pnpm bench:graphs run              # real verifications: costs tokens (about $0.01 per claim)
pnpm bench:graphs check            # structural checks of the newest run (free)
pnpm build                         # the visual pass serves the built app
pnpm bench:graphs visual           # screenshots and DOM measurements (free, offline)
pnpm bench:graphs gallery          # index.html contact sheet and _summary.md (free)
```

`run` needs a model endpoint (`MODEL_*`, read from `.env`; the key is never printed), network access and `uv`, like the
evaluation, and uses an in-memory repository. Nothing in the bench runs in CI except the unit tests
of its checks (`bench/graphs/*.test.ts`, part of `pnpm test`).

| Command and flag | Effect |
| --- | --- |
| `run --only a,b` | Run the listed claim ids only. |
| `run --skip-done` | Skip claims that already have a record in today's directory. |
| `run --parallel N` | N runs at a time, at most 3 (the INE servers are shared). |
| `run --max-usd X` | Stop starting runs once the estimated spend passes X (default 1). |
| `run --max-runs N` | Run at most N claims (default 60). |
| `check`, `visual`, `gallery --date YYYY-MM-DD` | Work on that run directory instead of the newest. |
| `visual --only a,b`, `visual --parallel N` | Selected claims; pages at once (default 3). |

## Files

| Path | Holds |
| --- | --- |
| `bench/graphs/claims.json` | The claims (`source`: `eval-tuning`, `eval-holdout` or `new`): the 29 of the evaluation sets plus ones written to stress the map (several operations, regions, long monthly series, chained calculations, claims INE cannot settle, vague periods, a very short and a very long claim), each with an `intent` tag. |
| `bench/graphs/run.ts` | Runner: one `out/<date>/<id>.json` per claim with the dictamen, the drafts, token usage, the event timeline (milliseconds since start, nodes per step) and the tool output the model read. |
| `bench/graphs/checks.ts` | Pure structural checks (below), unit-tested with crafted graphs. |
| `bench/graphs/geometry.ts` | Pure route and box geometry for the visual pass (bends, detours, crossings, overlaps). |
| `bench/graphs/visual.ts` | Seeds the records into `out/<date>/bench.db` through the SQLite adapter, starts `dist/composition/main.js` offline on a free port with that database, and drives Chromium. |
| `bench/graphs/gallery.ts` | Turns the measurements into findings; writes `index.html`, `_summary.md` and `_findings.json`. |
| `bench/reports/` | Committed reports of bench runs. |

`bench/graphs/out/` is git-ignored: records, `_checks.json`, `_visual.json`, screenshots under
`shots/`, the temporary database and the gallery.

## Structural checks

On the trail nodes: unique ids; kinds match id prefixes; every parent exists and was sent no later
than its child; no cycles; operations have no parents; every node climbs to an operation; the caps
(12 series per data step, 16 observations per series, 150 nodes; the cited figures `VerifyClaim`
places after the notary are outside them); labels not empty, not raw JSON,
not a bare code, not over 140 characters; periods well formed, one frequency per series, text order
equal to time order (the web lays a series out by text order); the same figure drawn twice from
series with one name; series with mixed units; every station present in the tool output the model
read.

Against the dictamen: every citation is a trail observation with the same value and period; every
computation is one calculation station of the finished map, fed by exactly its input observations,
and no other calculation station is drawn, also checked without refs or ids (the drawn
calculations, read as operation and entering observations, equal the computations read from their
inputs); live, a computation no calculator station announced, a
station whose sign flips at the end, and calculator calls the dictamen does not use; computations
over mixed units.

On the derived graph (`buildGraph` from `web/src/trace/graph.ts`): no dangling edge or cycle; every
station on a line that starts at an operation; every cited figure reaches the verdict terminus
(except a series the investigation never returned, which the map leaves out); every series and
figure the agent consulted is on the finished map (a station or inside a range); the drawn line of
a series never runs from a later period to an earlier one; cited figures followed by later stops
(the layout must send their line down a side lane; informational); stations no line leaves;
placeholder tables the web had to invent; empty and tiny maps; dotted endings.

Live: no node sent twice or relabelled; the streamed nodes equal the saved trail; time to the first
station, the longest stretch without a new station and without any event, and the tail from the
last station to the verdict.

## Visual checks

Each dictamen is opened at `/d/:id`, "Ver investigación" is pressed and the page is captured at
1440x900, 1280x720 and 375x812, light and dark (reduced motion, so nothing is mid-animation). In
the DOM the pass measures the default zoom, stations and terminus outside the map view, labels
wider than their column or cut by the view, label/label and label/line overlaps (tight text boxes
against points sampled along every drawn segment), lines drawn through the marker of a station that
is not one of their ends, the smallest text on screen (flagged under
10 px), the map's height in screens, and, from the path data, bends per edge, detours, routes that
run against the flow and crossings. It then opens a cited station's details and records which
stations they cover.
