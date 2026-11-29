import { h } from "../dom";
import type { View } from "../router";
import { app } from "../shell/app";

const EXAMPLES = [
  "El paro ha bajado del 10 % este año",
  "En 2025 murieron más personas de las que nacieron",
  "La criminalidad ha subido un 20 % en Madrid",
];

const NS = "http://www.w3.org/2000/svg";
// The rays' box is a square 2.1 times the engraving's width, centred on the beam's pivot (where the
// rays radiate from); in its units the engraving is 1000 wide.
const SIDE = 2100;
const PIVOT = { x: SIDE / 2, y: SIDE / 2 };

/**
 * A sunburst of fine rays behind the scales: deterministic lengths (a tiny LCG), so every visit
 * draws the same figure. Drawn as SVG, so it takes the ink of the theme and stays sharp.
 */
function rays(): SVGSVGElement {
  const el = document.createElementNS(NS, "svg");
  el.setAttribute("class", "rays");
  el.setAttribute("viewBox", `0 0 ${SIDE} ${SIDE}`);
  el.setAttribute("preserveAspectRatio", "xMidYMid meet");
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("focusable", "false");
  const g = document.createElementNS(NS, "g");
  g.setAttribute("class", "rays-turn");
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const n = 120;
  let d = "";
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const inner = 290 + rnd() * 80;
    const outer = inner + 100 + rnd() ** 1.6 * 560;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    d += `M${(PIVOT.x + c * inner).toFixed(1)} ${(PIVOT.y + s * inner).toFixed(1)}L${(PIVOT.x + c * outer).toFixed(1)} ${(PIVOT.y + s * outer).toFixed(1)}`;
  }
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", d);
  g.append(path);
  el.append(g);
  return el;
}

/**
 * Empty state: the headline, the composer and three examples on the left; on the right, Justice's
 * arm holding the scales (Matham after Goltzius, 1597, CC0) enters from the page edge, with fine
 * rays behind it. The art is decorative: hidden from assistive technology, its box reserved.
 */
export const homeView: View = (ctx) => {
  document.title = "Jovellanos";
  const slot = h("div", { class: "composer-slot" });
  const examples = h("ul", { class: "examples", "aria-labelledby": "examples-t" });
  for (const text of EXAMPLES) {
    const b = h("button", { type: "button", class: "example" }, text);
    b.addEventListener("click", () => app.composer.fill(text));
    examples.append(h("li", null, b));
  }
  const art = h("div", { class: "hero-art", "aria-hidden": "true" }, h("div", { class: "engraving" }));
  art.prepend(rays());
  const el = h(
    "div",
    { class: "empty" },
    art,
    h(
      "div",
      { class: "hero" },
      h("h1", { class: "visually-hidden", tabindex: "-1" }, "Jovellanos"),
      h(
        "p",
        { class: "empty-line" },
        h("span", { class: "light" }, "Comprueba una afirmación "),
        h("strong", null, "con los datos del INE."),
      ),
      // A vermilion hairline under the box draws itself as you type (style.css, .stage).
      h("div", { class: "stage" }, slot),
      h("div", { class: "try" }, h("p", { class: "label", id: "examples-t" }, "Prueba con"), examples),
    ),
  );
  if (ctx.claim) queueMicrotask(() => app.composer.fill(ctx.claim as string));
  return { el, composerSlot: slot, focus: () => app.composer.focus() };
};
