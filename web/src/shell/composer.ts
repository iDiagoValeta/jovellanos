import { ApiError } from "../api";
import { h } from "../dom";
import { waitText } from "../format";

const MAX = 500;
/** The box grows with the text up to this height (px), then scrolls. */
const MAX_HEIGHT = 220;

/**
 * Where the composer sends: a new claim (the default) or a follow-up of the conversation on screen.
 * The words change with it; the box, its text and its focus stay.
 */
export interface ComposerTarget {
  send(text: string): Promise<void>;
}

interface Mode {
  min: number;
  label: string;
  form: string;
  placeholder: string;
  narrowPlaceholder: string;
  button: string;
  buttonLabel: string;
}

const CLAIM: Mode = {
  min: 5,
  label: "Afirmación que quieres comprobar",
  form: "Comprobar una afirmación",
  placeholder: "Escribe una afirmación",
  narrowPlaceholder: "Tu afirmación",
  button: "Comprobar",
  buttonLabel: "Comprobar afirmación",
};
const FOLLOW_UP: Mode = {
  min: 3,
  label: "Pregunta o afirmación para seguir la conversación",
  form: "Seguir la conversación",
  placeholder: "Pregunta sobre esto o escribe otra afirmación",
  narrowPlaceholder: "Tu pregunta",
  button: "Enviar",
  buttonLabel: "Enviar a la conversación",
};

export interface Composer {
  el: HTMLElement;
  /** Puts text in the box (an example, a claim to retry) and focuses it. */
  fill(text: string): void;
  focus(): void;
  /** Sends to a conversation instead of starting a new verification; null goes back to claims. */
  setTarget(target: ComposerTarget | null): void;
}

/**
 * The claim box. It lives in the shell, so it survives navigation: centred in the empty state,
 * docked under the conversation everywhere else. `send` posts a new claim and navigates; on a
 * conversation the view sets a target and the box sends follow-ups there.
 */
export function createComposer(send: (claim: string) => Promise<void>): Composer {
  let target: ComposerTarget | null = null;
  /** A send is on its way. */
  let busy = false;
  let mode = CLAIM;
  const input = h("textarea", {
    id: "claim",
    name: "claim",
    rows: "1",
    "data-testid": "claim-input",
    "aria-describedby": "claim-error claim-length claim-hint claim-note",
    autocomplete: "off",
    spellcheck: "true",
  });
  // A refusal from the server: announced as it arrives.
  const error = h("p", { id: "claim-error", class: "composer-error", role: "alert" });
  // The length message changes with every keystroke, so it is not live: crossing the limit is
  // announced once, by `spoken`.
  const lengthMsg = h("p", { id: "claim-length", class: "composer-error" });
  const spoken = h("p", { class: "visually-hidden", role: "status" });
  const hint = h("p", { id: "claim-hint", class: "visually-hidden" });
  const submit = h("button", { type: "submit", class: "pill", "data-testid": "submit-claim" });
  const label = h("label", { for: "claim", class: "visually-hidden" });

  const sync = () => {
    // CSSOM writes are allowed by the CSP; only style attributes parsed from strings are not.
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, MAX_HEIGHT)}px`;
    // The box grows with the text; only past its maximum height may the text scroll inside it.
    input.style.overflowY = input.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
    const n = input.value.trim().length;
    // Only the length message is this function's: a refusal from the server stays until the next send.
    const over = n > MAX;
    if (over && !lengthMsg.textContent) spoken.textContent = `Has pasado del máximo de ${MAX} caracteres.`;
    else if (!over) spoken.textContent = "";
    lengthMsg.textContent = over ? `Quita ${n - MAX} caracteres: el máximo es ${MAX}.` : "";
    if (over) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    submit.disabled = busy || n < mode.min || over;
  };
  input.addEventListener("input", () => {
    // The reader is changing the text: a refusal of the previous one no longer applies to it.
    error.textContent = "";
    sync();
  });
  // On a phone the box is narrow: a long placeholder would wrap and be cut.
  const narrow = window.matchMedia("(max-width: 520px)");
  const words = () => {
    input.placeholder = narrow.matches ? mode.narrowPlaceholder : mode.placeholder;
    label.textContent = mode.label;
    hint.textContent = `Entre ${mode.min} y ${MAX} caracteres.`;
    form.setAttribute("aria-label", mode.form);
    if (!submit.textContent?.endsWith("…")) {
      submit.textContent = mode.button;
      submit.setAttribute("aria-label", mode.buttonLabel);
    }
  };
  narrow.addEventListener("change", () => words());

  const form = h(
    "form",
    { class: "composer", novalidate: true },
    label,
    hint,
    h("div", { class: "composer-row" }, h("div", { class: "composer-box" }, input, submit)),
    lengthMsg,
    error,
    spoken,
    // The permanent disclaimer travels with the composer, so it is on every page and on phones.
    h(
      "p",
      { id: "claim-note", class: "composer-note" },
      "Independiente del INE; cada cifra se comprueba con su ",
      h(
        "span",
        { class: "nowrap" },
        "API. ",
        h("a", { href: "/aviso", "data-link": true, class: "text-action" }, "Aviso"),
      ),
    ),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    // One send at a time: Enter calls requestSubmit(), which ignores the disabled button.
    if (busy) return;
    const text = input.value.trim();
    if (text.length < mode.min || text.length > MAX) return;
    busy = true;
    submit.disabled = true;
    submit.textContent = "Enviando…";
    submit.setAttribute("aria-label", "Enviando…");
    try {
      await (target ? target.send(text) : send(text));
      // Only what was sent is cleared: text typed while it was on its way stays in the box.
      const now = input.value.trimStart();
      if (now.startsWith(text)) input.value = now.slice(text.length).trimStart();
      error.textContent = "";
    } catch (err) {
      error.textContent =
        err instanceof ApiError && err.status === 0
          ? "No hay conexión con el servidor. Comprueba tu red y vuelve a intentarlo."
          : err instanceof ApiError && err.status === 429
            ? // The server says which limit it is (a burst, a daily quota, the global cap) and when.
              `${err.message}${err.retryAfter ? ` Podrás volver a intentarlo dentro de ${waitText(err.retryAfter)}.` : ""}`
            : err instanceof ApiError && [400, 404, 409].includes(err.status)
              ? // The server's own Spanish reason: the conversation is busy, full or gone.
                err.message
              : `El servidor no ha podido aceptar ${target ? "el mensaje" : "la afirmación"}. Vuelve a intentarlo en unos segundos.`;
    } finally {
      busy = false;
      submit.textContent = mode.button;
      submit.setAttribute("aria-label", mode.buttonLabel);
      sync();
    }
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  // scrollHeight is 0 until the box is attached and laid out, and the box moves between the home
  // page and the dock: size it again whenever its width changes.
  new ResizeObserver(() => sync()).observe(form);
  words();
  sync();

  return {
    el: form,
    fill(text) {
      input.value = text;
      sync();
      input.focus();
    },
    focus: () => input.focus({ preventScroll: true }),
    setTarget(next) {
      target = next;
      mode = next ? FOLLOW_UP : CLAIM;
      error.textContent = "";
      words();
      sync();
    },
  };
}
