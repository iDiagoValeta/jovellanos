# web

Reader interface of Jovellanos: Vite, vanilla TypeScript, plain CSS. Spanish (es-ES) strings.

```bash
pnpm --filter web dev                 # dev server on :5173, proxies /api to :8787
VITE_MOCK=1 pnpm --filter web dev     # same, but /api is served from web/mock fixtures
pnpm --filter web build               # web/dist (the mock is never part of it)
```

The wire types in `src/types.ts` mirror `src/domain/dictamen.ts`, `src/domain/thread.ts`,
`ProgressEvent` and `TurnEvent`; update both together. The SSE streams are read as default `message`
events whose `data` is one JSON event.

## Layout

One system with the promo site (`site/style.css`): a 4 px spacing scale (`--s-1` to `--s-10`), one
conversation column (`--measure`, 640 px; reading text stops at `--read-max`, 64ch, about 75
characters), one control height (`--control`, 40 px, 44 px on touch screens), one type format per
role (`--t-*` for text, `--d-*` for display) and the breakpoints 600 / 900 / 1200 / 1680 plus
`max-height: 500px` (where the phone bar and the docked composer scroll with the page). From 900 px
of column an answer (and a reasoned reply) uses the width: the ruling and the reasoning on the
left, and beside them a sticky column with the verdict's mark, the key figure, the calculations and
the sources; the live card, notes and composer keep to the reasoning's column, and while the agent
works the page already has that shape. From 1600 px the map opens beside an answer by itself,
without taking the focus, unless the reader closed it (remembered). The home page centres its text
in the width the engraving leaves, and stacks the engraving above it under 840 px of column.
Scrollbars appear only where something scrolls, thin and in the palette; nothing scrolls sideways.

Motion is transform and opacity only, 150 to 400 ms on one curve (`--ease-out`), and stops under
`prefers-reduced-motion`: a vermilion hairline under the home page's box draws itself as you type;
a hairline scans the live card's top edge and a point pulses on the step in progress; stations of
the newest step ignite with a ring and the line that reached them is drawn in vermilion; a ruling
arrives in steps (headline, verdict word, its mark inking in, then the reasoning and the evidence),
the map's terminus draws in, and the panel slides in from the side.

A conversation, laid out like a chat app:

- **History** (`src/shell/sidebar.ts`): the left column lists this browser's own claims, grouped
  by day, each a link to its `/d/:id` permalink (no reload; one already opened in this visit needs
  no request). It comes from the local store (below), not from the server. Opening someone else's
  permalink does not add it: the history is what you checked. The current one is marked, the
  verdict is a small mark with its own shape and a word. "Borrar mi historial" empties it, with
  "Deshacer" for a few seconds.
  Collapsible to a rail from 900 px (a rail by default from 900 to 1199 px, and it folds by itself
  while the map is open below 1680 px, coming back when it closes), a drawer on phones.
- **Storage notice** (`src/shell/notice.ts`): on a first visit, a quiet strip across the top
  (not a modal), first in the focus order after the skip link, with two equal answers, "Guardar
  historial" and "No guardar". It also says that a claim's text goes to the model that drafts the
  verdict (DeepSeek, in China, unless another is configured); on a phone it says so in two short
  lines. The answer is kept and can be changed from "Privacidad" in the history's foot. While it
  shows, the home page's engraving fits the height left under it (`--notice-h`).
- **Aviso** (`src/views/aviso.ts`, route `/aviso`): what Jovellanos is and is not, who answers for
  the claims, the INE attribution, that it runs on the user's own machine, where a claim's text
  goes (the configured provider; DeepSeek by default, whose privacy policy keeps the data on servers
  in China, outside the EU; nowhere with a local model; the page also says which provider this
  installation uses, from `GET /api/provider`), that INE is queried, what the local database keeps (claims, dictámenes, conversations and
  hourly usage, with no expiry) and how to forget it, what the browser keeps, and the engraving's
  credit. A permanent line under the composer and a reminder under each answer
  link to it.
- **Rate limits**: a refused claim shows the server's own message (which limit it hit) and, from
  `Retry-After`, when to try again.
- **Conversation** (`src/views/`): the claim as the reader's message and Jovellanos' reply under
  it. While the agent works the reply is the waiting state (`live.ts`); then the answer
  (`answer.ts`): the ruling, the reasoning with `[1]` (source) and `[A]` (calculation) references
  that jump to them, the key figure and the calculations, sources with their values and
  `INEbase ↗`/`API ↗` links (https only), caveats and the steps of the investigation. When the
  ruling arrives, focus moves to it only if the reader was not busy elsewhere (typing the next
  claim, exploring the map); otherwise it is announced. `/d/:id` (`dictamen.ts`) shows one
  dictamen, never changed, with "Continuar la conversación" under it. A conversation is
  `/c/:id` (`thread.ts`, with `dictamen-block.ts` for each dictamen and `turn.ts` for each
  follow-up): the dictamen it continues (and a link to it alone), then the follow-ups: the
  reader's message, then a reply labelled "Razonamiento sobre datos ya comprobados" (prose with
  `[1]`/`[A]` references to the verified figures it rests on, each with the claim that verified it,
  a fixed notice for a dictamen that made no ruling, and no verdict mark), a new dictamen with its
  own live trail and map, or a short out-of-scope reply; a note says when a message asked two
  things. A reply lands in a live region that stays `aria-busy` until it is complete, and takes the
  focus only from a reader who was not typing.
- **Composer** (`src/shell/composer.ts`): one claim box that lives in the shell, under the headline on the
  home page (a vermilion hairline under it draws itself as you type) and
  docked under the conversation everywhere else. On the home page it starts a new dictamen. Under a
  dictamen or a conversation it has its own label ("Pregunta o afirmación para seguir la
  conversación"): on `/c/:id` it sends to that conversation; on `/d/:id` the first message opens
  this reader's conversation (or the one this browser already started for that dictamen) and goes
  there, keeping the focus in the box. "Nueva verificación" goes back to the home page. A server
  refusal (the conversation is busy, a limit) stays under the box until the next send.
- **Investigation** (`src/shell/panel.ts`, `src/views/investigation.ts`): the map in a right side
  panel, opened from the answer ("Ver investigación") or live while the agent works; a full-screen
  sheet on phones. On phones the drawer and the sheet are modal: the page behind is inert and does
  not scroll. Esc closes the legend or the station details, then the panel.

## What the browser stores

`src/local-store.ts` is the only code that touches `localStorage`. There are no cookies, no
analytics and no identifiers, and nothing it keeps is sent anywhere.

| Key | Holds | Written |
| --- | --- | --- |
| `jovellanos-storage-v1` | The answer to the notice: `local` or `none`. | Always, once answered. |
| `jovellanos-history-v1` | `{ v: 1, entries }`: id, claim, verdict and date of each claim sent from this browser, newest first, at most 100; an entry continued in a conversation also keeps that conversation's id, and opens it. | Only with `local`. |
| `jovellanos-theme`, `jovellanos-sidebar`, `jovellanos-map` | Manual theme; history folded to its rail; map closed or opened by hand (from 1600 px the map opens beside an answer unless it is `closed`). | When the reader sets them by hand, consent or not (user-chosen interface settings, exempt under the AEPD cookie guide). |

Until the reader answers, and with `none`, the history lives in memory for the visit; choosing
`none` also removes the stored history. A corrupt or unreadable store is treated as
empty. A claim left running is settled from `GET /api/dictamenes/:id` on the next visit. The
server endpoint `GET /api/dictamenes` (recent dictámenes from everyone) still exists, but the web
app no longer calls it.

## The waiting state

A run sends its steps as they happen, with silences between them: model turns of 1 to 5 s and
the occasional slow INE call (16 s measured for one table search on 2026-11-28). The waiting state
never looks frozen and never invents progress: a hairline scans the card's top edge while the run
is open, the elapsed time runs, and two things are kept apart: one line, led by a pulsing point, says what is pending
now, from the last event (the INE's answer to a named request, the next step, the draft, the
notary), and the list under it holds each real result as it arrives. After 4 quiet seconds the
time since the last step appears. With reduced motion the light holds still and only the text
changes.

## La traza

The agent's path through INE is drawn as a transit map: each operation is a line, and tables,
chosen values, series, observations and calculations are stations along it. The lines converge on
the verdict terminus, a diamond in the verdict's colour. The map comes from the `nodes` of each
`trail` step (see `TraceNode` in `src/types.ts`) plus the dictamen's citations and computations, so
a permalink redraws it.

- `src/trace/graph.ts` builds the graph; `layout.ts` is a deterministic layered layout (layers by
  kind, barycentre ordering, isotonic cross positions, orthogonal routing with rounded corners);
  `render.ts` draws SVG lines and markers with HTML buttons for labels and keyboard access;
  `viewport.ts` is the pan and zoom arithmetic; `palette.ts` gives the first operation ink and any
  further one a restrained tone.
- Legibility: the map flows top to bottom and opens whole only when that keeps it at 87 % or more
  (codes and periods, the smallest text, at 10 px). A bigger map opens at 87 %, or at its width if
  that is smaller but never below 75 %, on what the verdict rests on: the cited figures, the
  calculations and the terminus sit at the bottom of the view, centred across it when the map is
  wider than the view; live, the view follows the newest station. Where the view cuts the map, that
  side fades out, and when the operations at the top are cut a pinned label names them and brings
  them back. "Ajustar" always shows the whole map, at any scale. The drawing is compacted: a
  finished map with figures keeps every figure the agent consulted (series none of whose figures is
  cited are drawn muted) and leaves out only operations, tables and values that gave no figure;
  each series is one straight column, at most three calculations sit side by side (two on a phone)
  and the rest wrap onto further rows, a map with no figure stacks its operations and tables in one
  column, the filter values sit close together, rows are spaced from the measured height of their
  labels, names longer than 56 characters are cut at a word (the details keep them whole), figure
  columns are as wide as their longest figure, and label widths are chosen per map (wide for a lone
  column, narrow for a fan-out) to fit it largest.
  Zoom with the buttons, the wheel, a pinch or `+`/`-`/`0`; pan by dragging. Names wrap in full
  (series names lose their trailing totals, which the details keep). Codes are in mono.
- The legend and zoom sit in a strip above the map, so nothing hides under them; the selected
  station's details float over the bottom of the map and the station is kept clear of them.
- The observations of a series are stops along its line in time order. A cited figure with later
  stops below it sends its line to the calculation or the verdict down a lane beside the column, on
  the side without labels, so that line never passes through the later stops. Cited figures are
  filled stations with a check; uncited ones are small open stops labelled with their value, and
  two or more in a row become one station ("+2 datos"). The calculations of a finished map are the
  dictamen's computations, fed by exactly their cited inputs; calculator calls it does not use are
  drawn only live. Lines into a calculation or the terminus merge on one bar. Clicking a station shows its source: series, code, period, value with unit,
  the notary's status and links.
- While the agent works, the stations of the newest step ignite (a ring flashes out, then pulses
  calmly) and the line that reached them is drawn in vermilion before it settles into its own ink.

## Visual language

"Tinta y bermellón": a dark canvas first (`#15120f`, ink `#ece6da`), and a light one (`#f1ece3`,
ink `#17130f`) by system preference or the manual toggle. Huge light condensed display type
(Oswald 200 to 400) for the empty-state line, the ruling, section titles and the key figure; a
classical serif (EB Garamond) for what people read and for the interface, its italics kept for
the claim, placeholders and a caption or two; Oswald again, uppercase, for buttons; IBM Plex Mono
only for series codes, periods, values and tiny labels. Hairlines
instead of boxes, lots of air. Vermilion (`#e2502c`, `#c8401f` in light) marks actions, links,
the selected station and the agent at work. Each
verdict's mark has its own shape as well as its colour, the same in the answer, the history and
on the map: a solid diamond (justified), a cross (unjustified), a half-filled diamond
(misleading), a hollow one (no data).

The empty state shows Justice's arm holding the scales, cut out of an engraving by Jacob Matham
after Hendrick Goltzius (1597, CC0; one cord of the left-hand pan, cut off by the scan's edge,
restored digitally), entering from the right edge with fine SVG rays turning very
slowly behind it (still with reduced motion). The rays fade out radially and are hidden behind
the arm and the scales by a small silhouette mask (`src/assets/scales-silhouette.webp`). The
cut-out is one alpha-only WebP (`src/assets/justitia-scales.webp`, 1251 px wide, 16 alpha
levels) used as a CSS mask over the theme's ink, so it is dark on light and light on dark; the
scales alone (`src/assets/scales-mark.webp`) close each answer.

Fonts are self-hosted (`src/fonts.css`): the Latin subsets of Oswald, EB Garamond and IBM Plex
Mono from pinned `@fontsource` packages (OFL), so the page contacts no third party.

![Empty state](docs/screenshots/home.png)
![The investigation live](docs/screenshots/trace-live.png)
![A dictamen with its map, on desktop](docs/screenshots/trace-desktop.png)
![The map on a phone](docs/screenshots/trace-mobile.png)
![Dark mode](docs/screenshots/trace-dark.png)
![A follow-up answered with reasoning over verified figures](docs/screenshots/conversation-1440-light.png)
![The same on a phone, dark](docs/screenshots/conversation-375-dark.png)
