import { h } from "../dom";
import {
  COMPUTATION_NAME,
  clock,
  duration,
  figure,
  ledger,
  longDate,
  num,
  numPart,
  OBJECTION_LABEL,
  safeHttpsUrl,
  shortName,
  tidy,
  unitPart,
  VERDICT_LABEL,
  verdictOf,
} from "../format";
import { onMap } from "../trace/graph";
import type { Citation, Dictamen } from "../types";
import { splitRefs } from "./refs";

/** External link only for a valid https URL; otherwise plain text. */
export function extLink(raw: string, label: string): HTMLElement {
  const url = safeHttpsUrl(raw);
  if (!url) return h("span", { class: "no-link", title: "Enlace no disponible" }, label);
  return h("a", { href: url, target: "_blank", rel: "noopener noreferrer", class: "ext" }, `${label} ↗`);
}

export interface AnswerHooks {
  /**
   * Prefix of the element ids of this answer, so several answers of one conversation never share
   * an id. "" for the conversation's first dictamen.
   */
  prefix?: string;
  /** A source's "Ver en el mapa": open the map at that citation's station. */
  showOnMap(ref: string): void;
  /** "Ver el mapa". */
  openMap(opener: HTMLElement): void;
  copyLink: HTMLElement;
}

export interface Answer {
  el: HTMLElement;
  /** Marks the sentences that cite any of `refs`; empty clears. */
  mark(refs: readonly string[]): void;
  focus(): void;
}

const SPLIT = /(?<=[.!?…])\s+(?=[A-ZÁÉÍÓÚÑ¿¡«"“(])/;

/** What a reader sees for a ref: sources are numbered 1, 2...; calculations are lettered A, B... */
const refText = (d: Dictamen, ref: string): string => {
  const i = d.citations.findIndex((c) => c.ref === ref);
  if (i >= 0) return String(i + 1);
  const k = d.computations.findIndex((c) => c.ref === ref);
  return k >= 0 && k < 26 ? String.fromCharCode(65 + k) : ref;
};

/** Brings a source or calculation into view and flashes it, so a [1] in the text is easy to follow. */
export function jump(id: string): void {
  const target = document.getElementById(id);
  if (!target) return;
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
  target.classList.remove("flash");
  void target.offsetWidth;
  target.classList.add("flash");
  target.focus({ preventScroll: true });
}

/**
 * Reasoning text with its references ([c1], [k1]) as buttons that jump to the source or the
 * calculation. `label` is what the reader sees for a ref ("1", "A"); `target` the id it jumps to.
 */
export function renderProse(
  text: string,
  known: ReadonlySet<string>,
  label: (ref: string) => string,
  target: (ref: string) => string,
): HTMLElement {
  const wrap = h("div", { class: "prose" });
  for (const para of text.split(/\n\s*\n/).filter((t) => t.trim())) {
    const p = h("p");
    for (const sentence of tidy(para.trim()).split(SPLIT)) {
      const refs = [...sentence.matchAll(/\[([ck]\d+)\]/g)]
        .map((m) => m[1] as string)
        .filter((r) => known.has(r));
      const span = h("span", { class: "sentence" });
      if (refs.length > 0) span.dataset.refs = refs.join(" ");
      for (const piece of splitRefs(sentence, known)) {
        if ("text" in piece) {
          span.append(piece.text);
          continue;
        }
        const { ref } = piece;
        const b = h(
          "button",
          {
            type: "button",
            class: "ref",
            "data-ref": ref,
            "aria-label": `Ir ${ref.startsWith("k") ? "al cálculo" : "a la fuente"} ${label(ref)}`,
          },
          `[${label(ref)}]`,
        );
        b.addEventListener("click", () => jump(target(ref)));
        // The word before, the reference and its punctuation never break apart.
        span.append(h("span", { class: "ref-glue" }, piece.before ? `${piece.before} ` : "", b, piece.after));
      }
      span.append(" ");
      p.append(span);
    }
    wrap.append(p);
  }
  return wrap;
}

/**
 * The key figure inside a cartouche (rounded frame with diamond ends), then the calculations. The
 * other cited figures are not repeated here: they are listed, with their values, under the sources.
 */
function figures(d: Dictamen, failed: Set<string>, p: string): HTMLElement | null {
  if (d.citations.length === 0) return null;
  const cites = new Map(d.citations.map((c) => [c.ref, c]));
  const key = d.citations[0] as Citation;
  const f = figure(key.observation, key.observation.value);
  const pct = f.percent;
  const keyBox = h(
    "figure",
    { class: "cartouche-wrap" },
    h(
      "div",
      { class: "cartouche" },
      h(
        "span",
        { class: "cartouche-value" },
        h("span", { "data-testid": "key-figure" }, f.big),
        pct ? h("span", { class: "unit" }, " %") : null,
      ),
    ),
    h(
      "figcaption",
      null,
      h(
        "span",
        { class: "cap-name" },
        `${shortName(key.observation.seriesName)}${unitPart(f) ? ` (${unitPart(f).toLowerCase()})` : ""}`,
      ),
      h(
        "span",
        { class: "cap-code" },
        `[1] ${key.observation.seriesCode}, ${key.observation.period}${failed.has(key.ref) ? ". No coincide con la API" : ""}`,
      ),
    ),
  );
  const rest = h("ul", { class: "figure-list" });
  for (const k of d.computations) {
    const { formula, result } = ledger(k, cites);
    const inputs = k.inputs.map((r) => `[${refText(d, r)}]`).join(" y ");
    rest.append(
      h(
        "li",
        { id: `${p}ref-${k.ref}`, tabindex: "-1" },
        h("span", { class: "fl-ref" }, `[${refText(d, k.ref)}]`),
        h("span", { class: "fl-value" }, result),
        h(
          "span",
          { class: "fl-what" },
          `${COMPUTATION_NAME[k.kind]}. ${k.label}`,
          h("span", { class: "fl-formula" }, ` ${formula}${inputs ? ` con ${inputs}` : ""}`),
        ),
      ),
    );
  }
  return h(
    "section",
    { class: "figures", "aria-labelledby": `${p}cifras-t` },
    h(
      "h2",
      { id: `${p}cifras-t`, class: "section-title" },
      rest.childElementCount > 0 ? "Cifras clave" : "Cifra clave",
    ),
    keyBox,
    rest.childElementCount > 0 ? rest : null,
  );
}

function sources(d: Dictamen, failed: Set<string>, hooks: AnswerHooks, p: string): HTMLElement {
  const list = h("ol", { class: "sources", "aria-labelledby": `${p}fuentes-t` });
  d.citations.forEach((c, i) => {
    const f = figure(c.observation, c.observation.value);
    const ok = !failed.has(c.ref);
    // A series the investigation never returned has no station: say so instead of a dead button.
    const mapLink = onMap(d, c.ref)
      ? h("button", { type: "button", class: "text-action" }, "Ver en el mapa")
      : h("span", { class: "faint" }, "Fuera del mapa: la investigación no consultó esta serie");
    if (mapLink instanceof HTMLButtonElement) mapLink.addEventListener("click", () => hooks.showOnMap(c.ref));
    list.append(
      h(
        "li",
        { id: `${p}ref-${c.ref}`, tabindex: "-1", "data-testid": "citation", "data-ref": c.ref },
        h("span", { class: "src-n" }, `[${i + 1}]`),
        h(
          "div",
          { class: "src" },
          h("p", { class: "src-name" }, c.observation.seriesName),
          h(
            "p",
            { class: "src-data" },
            `${c.observation.seriesCode}, ${c.observation.period}: `,
            h("strong", null, numPart(f)),
            unitPart(f) ? ` ${unitPart(f)}` : "",
            f.exact ? h("span", { class: "faint" }, ` (${f.exact})`) : null,
          ),
          h(
            "p",
            { class: "src-meta" },
            ok
              ? h(
                  "span",
                  { class: "notary", "data-testid": "notary-ok" },
                  h("span", { class: "dia", "aria-hidden": "true" }),
                  "Comprobada con la API del INE",
                )
              : h(
                  "span",
                  { class: "notary ko" },
                  h("span", { class: "dia", "aria-hidden": "true" }),
                  "No coincide con la API del INE",
                ),
            extLink(c.ineUrl, "INEbase"),
            extLink(c.apiUrl, "API"),
            mapLink,
          ),
        ),
      ),
    );
  });
  return h(
    "section",
    { class: "block", "aria-labelledby": `${p}fuentes-t` },
    h("h2", { id: `${p}fuentes-t`, class: "section-title" }, "Fuentes"),
    list,
  );
}

/**
 * The investigation as it happened, folded under the answer: each result and note. The tool calls
 * themselves ("Consulto «ine_…»") are left out: their result says what they found, in plain words.
 */
function steps(d: Dictamen): HTMLElement {
  const list = h("ol", { class: "fold-steps" });
  const origin = Date.parse(d.trail[0]?.at ?? "");
  const shown = d.trail.filter((step) => step.kind !== "tool_call");
  for (const step of shown) {
    const t = Date.parse(step.at);
    list.append(
      h(
        "li",
        null,
        h("span", { class: "faint" }, Number.isNaN(t) || Number.isNaN(origin) ? "" : `+${clock(t - origin)}`),
        h("span", null, step.summary),
      ),
    );
  }
  return h(
    "details",
    { class: "fold" },
    h("summary", null, `Pasos de la investigación (${shown.length})`),
    list,
  );
}

/** Jovellanos' reply: the ruling (serif, light, then the verdict in bold), the reasoning, the figures and sources. */
export function buildAnswer(d: Dictamen, hooks: AnswerHooks): Answer {
  const verdict = verdictOf(d.verdict);
  const failed = new Set(d.objections.flatMap((o) => (o.ref ? [o.ref] : [])));
  const heading = h(
    "h2",
    { tabindex: "-1" },
    h("span", { class: "headline" }, tidy(d.headline)),
    h(
      "span",
      { class: "vword" },
      h("span", { class: "dia", "aria-hidden": "true" }),
      h("span", null, h("span", { "data-testid": "verdict" }, VERDICT_LABEL[verdict]), "."),
    ),
  );
  const p = hooks.prefix ?? "";
  const known = new Set([...d.citations.map((c) => c.ref), ...d.computations.map((k) => k.ref)]);
  const text = renderProse(
    d.reasoning,
    known,
    (ref) => refText(d, ref),
    (ref) => `${p}ref-${ref}`,
  );

  // The answer is read in three parts: the ruling and its reasoning (head), the figures and sources
  // it rests on (aside: a sticky column beside the reasoning on wide screens), then the caveats,
  // the steps and the colophon (tail).
  const parts: (HTMLElement | null)[] = [];
  const evidence: (HTMLElement | null)[] = [];
  const after: (HTMLElement | null)[] = [];
  if (d.objections.length > 0) {
    const list = h("ul");
    for (const o of d.objections) {
      const n = o.ref ? d.citations.findIndex((c) => c.ref === o.ref) + 1 : 0;
      list.append(
        // The label says why; the notary's own detail is English for developers and never shown.
        h("li", null, OBJECTION_LABEL[o.code], n > 0 ? ` (fuente ${n})` : o.ref ? ` (${o.ref})` : ""),
      );
    }
    parts.push(
      h(
        "section",
        { class: "note-panel", role: "note", "aria-labelledby": `${p}obj-t` },
        h("h2", { id: `${p}obj-t`, class: "label" }, "Sin veredicto"),
        h(
          "p",
          null,
          "No se han podido comprobar todas las cifras, así que este dictamen no tiene veredicto. Estos son los motivos:",
        ),
        list,
      ),
    );
  }
  evidence.push(figures(d, failed, p));
  if (d.citations.length > 0) evidence.push(sources(d, failed, hooks, p));
  if (d.caveats.length > 0) {
    const list = h("ul", { class: "caveats" });
    for (const c of d.caveats) list.append(h("li", null, tidy(c)));
    after.push(
      h(
        "section",
        { class: "block", "aria-labelledby": `${p}adv-t` },
        h("h2", { id: `${p}adv-t`, class: "section-title" }, "Ten en cuenta"),
        list,
      ),
    );
  }

  const n = d.citations.length;
  const count =
    n === 0
      ? "No cita ninguna cifra del INE."
      : d.objections.length > 0
        ? `${n === 1 ? "1 cifra citada" : `${num(n)} cifras citadas`}, con comprobaciones pendientes.`
        : n === 1
          ? "1 cifra citada, comprobada con la API del INE."
          : `${num(n)} cifras citadas, todas comprobadas con la API del INE.`;

  const mapBtn = h(
    "button",
    { type: "button", class: "pill outline", "aria-controls": "investigacion", "aria-expanded": "false" },
    "Ver el mapa",
  );
  mapBtn.addEventListener("click", () => hooks.openMap(mapBtn));

  const el = h(
    "article",
    { class: `answer v-${verdict}`, "aria-label": "Respuesta de Jovellanos" },
    h(
      "div",
      { class: "answer-head" },
      h("section", { class: "verdict", "aria-label": "Veredicto" }, heading),
      text,
      ...parts,
    ),
    evidence.some(Boolean) ? h("div", { class: "answer-aside" }, ...evidence) : null,
    h(
      "div",
      { class: "answer-tail" },
      ...after,
      d.trail.length > 0 ? steps(d) : null,
      h("div", { class: "answer-actions" }, mapBtn, hooks.copyLink),
      h(
        "p",
        { class: "reminder" },
        "Comprobado solo con datos del INE: puede no recoger matices que el INE no mide. La afirmación es responsabilidad de quien la escribe. ",
        h("a", { href: "/aviso", "data-link": true, class: "text-action" }, "Aviso"),
      ),
      h(
        "p",
        { class: "colophon" },
        `Redactado por ${d.model} en ${duration(d.durationMs)} el ${longDate(d.createdAt)}. ${count}`,
      ),
      // The engraved scales once more, small, as the end mark of a ruling.
      h("div", { class: "end-mark", "aria-hidden": "true" }),
    ),
  );

  return {
    el,
    mark(refs) {
      for (const s of el.querySelectorAll<HTMLElement>(".sentence")) {
        const mine = (s.dataset.refs ?? "").split(" ");
        s.classList.toggle(
          "hit",
          refs.some((r) => mine.includes(r)),
        );
      }
    },
    focus: () => heading.focus({ preventScroll: true }),
  };
}
