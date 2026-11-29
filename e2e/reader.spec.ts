/**
 * The reader's journey in a real browser against the built app in offline mode. Selectors are
 * roles, accessible names, headings, links and visible text (verdict labels, "Comprobada"), so a
 * redesign that keeps the semantics keeps these tests; no CSS classes or layout are asserted.
 * Every test runs alone (`--grep` works): a dictamen or a conversation it needs comes from a fixture
 * made through the API, never from another test.
 */
import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, type Browser, test as base, expect, type Page } from "@playwright/test";

const CLAIM = "El paro ha bajado del 10 % este año";

/** Polls until `ok` holds: the offline demo takes a few seconds per verification. */
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A finished dictamen of CLAIM, made through the API: its path, /d/:id. */
async function makeDictamen(api: APIRequestContext): Promise<string> {
  const { id } = (await (await api.post("/api/dictamenes", { data: { claim: CLAIM } })).json()) as {
    id: string;
  };
  await until(async () => (await api.get(`/api/dictamenes/${id}`)).status() === 200, "the dictamen");
  return `/d/${id}`;
}

/** A conversation on a dictamen with a reasoned reply and a new verification: its path, /c/:id. */
async function makeConversation(api: APIRequestContext, dictamen: string): Promise<string> {
  const { id } = (await (
    await api.post("/api/threads", { data: { dictamenId: dictamen.slice(3) } })
  ).json()) as { id: string };
  for (const text of ["¿Eso significa que se vive mejor?", "¿Y en Andalucía?"]) {
    await api.post(`/api/threads/${id}/messages`, { data: { text } });
    await until(async () => {
      const t = (await (await api.get(`/api/threads/${id}`)).json()) as {
        pending: unknown;
        turns: { question: string; intent: string; dictamen?: unknown }[];
      };
      const turn = t.turns.at(-1);
      return !t.pending && turn?.question === text && (turn.intent !== "verify" || !!turn.dictamen);
    }, `the reply to "${text}"`);
  }
  return `/c/${id}`;
}

const test = base.extend<object, { dictamen: string; conversation: string }>({
  // Fonts are self-hosted, but nothing outside the app is ever fetched: a stray request fails.
  page: async ({ page }, use) => {
    await page.route(
      (url) => !["127.0.0.1", "localhost"].includes(url.hostname),
      (route) => route.abort(),
    );
    await use(page);
  },
  // Made once per worker, on demand: the tests that need one share it, but never depend on each other.
  dictamen: [
    async ({ playwright }, use, info) => {
      const api = await playwright.request.newContext({ baseURL: info.project.use.baseURL ?? "" });
      await use(await makeDictamen(api));
      await api.dispose();
    },
    { scope: "worker" },
  ],
  conversation: [
    async ({ playwright, dictamen }, use, info) => {
      const api = await playwright.request.newContext({ baseURL: info.project.use.baseURL ?? "" });
      await use(await makeConversation(api, dictamen));
      await api.dispose();
    },
    { scope: "worker" },
  ],
});

// On a dictamen the composer continues its conversation, and says so.
const FOLLOW_UP = "Pregunta o afirmación para seguir la conversación";
const luminance = (page: Page) =>
  page.evaluate(() => {
    const [r = 0, g = 0, b = 0] = (
      getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g) ?? []
    ).map(Number);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  });
const horizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("the empty state offers the composer and examples", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Jovellanos");
  const input = page.getByRole("textbox", { name: "Afirmación que quieres comprobar" });
  const submit = page.getByRole("button", { name: "Comprobar afirmación" });
  await expect(input).toBeVisible();
  await expect(submit).toBeDisabled(); // nothing to check yet
  await input.fill("hola");
  await expect(submit).toBeDisabled(); // under 5 characters
  await page.getByRole("button", { name: CLAIM }).click();
  await expect(input).toHaveValue(CLAIM);
  await expect(submit).toBeEnabled();
  // Three plain-text examples under the composer, no hero slogan.
  await expect(page.getByRole("button", { name: /^(El paro|En 2025|La criminalidad)/ })).toHaveCount(3);
});

test("submitting a claim shows the investigation live, then a verified verdict", async ({ page }) => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) if (n.textContent) seen.push(n.textContent);
      }
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/");
  await page.getByRole("button", { name: CLAIM }).click();
  await page.getByRole("button", { name: "Comprobar afirmación" }).click();

  // Live: the reply says what is pending and lists what is done, while no verdict exists yet.
  await expect(page).toHaveURL(/\/d\/[A-Za-z0-9]+$/);
  const permalink = new URL(page.url()).pathname;
  const status = page.getByRole("log", { name: "Estado de la investigación" });
  await expect(status).toBeVisible(); // replaced as the run moves on: the lines seen are recorded below
  await expect(page.getByRole("region", { name: "Veredicto" })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(CLAIM);
  await expect(page.getByTestId("live-trail")).toBeVisible();

  // The reader starts the next claim while waiting: the verdict must not take the focus or the text.
  // Until the dictamen is published there is nothing to continue: the box checks claims.
  const composer = page.locator("#claim");
  await expect(page.getByRole("textbox", { name: "Afirmación que quieres comprobar" })).toBeVisible();
  const NEXT = "El paro juvenil supera el 25 %";
  await composer.click();
  await composer.pressSequentially(NEXT);

  // Final: the ruling (headline + verdict), the key figure and the sources list.
  const verdict = page.getByRole("region", { name: "Veredicto" });
  await expect(verdict).toBeVisible({ timeout: 15_000 });
  await expect(verdict).toContainText("Justificada");
  await expect(verdict.getByRole("heading", { level: 2 })).toContainText("10,18");
  await expect(page.getByTestId("live-trail")).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(NEXT);
  // Published, the dictamen can be continued: the same box now says so, text and focus kept.
  await expect(page.getByRole("textbox", { name: FOLLOW_UP })).toBeFocused();
  await composer.fill("");

  // The lines flash by before the answer replaces them, so they were recorded as they appeared:
  // what was pending in plain words (no tool names), then each figure the notary checked.
  const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  const at = (text: string) => seen.findIndex((t) => t.includes(text));
  expect(at("Busco la operación estadística…")).toBeGreaterThanOrEqual(0);
  expect(at("ine_select")).toBe(-1);
  const pending = at("El fedatario comprueba las cifras con la API del INE…");
  expect(pending).toBeGreaterThan(at("Busco la operación estadística…"));
  expect(at("El fedatario confirma EPA452434, 2026T3 = 10,18 ✓")).toBeGreaterThan(pending);
  expect(at("El fedatario confirma EPA452434, 2026T2 = 9,87 ✓")).toBeGreaterThan(pending);
  await expect(page.getByTestId("key-figure")).toHaveText("10,18");

  // The map lives in the side panel, opened from the answer. It is a named group; its route is
  // described in text for screen readers.
  const map = page.getByRole("group", { name: "Mapa del recorrido por el INE" });
  await expect(map).toBeHidden();
  await page.getByRole("button", { name: "Ver el mapa" }).click();
  await expect(map).toBeVisible();
  await expect(map.getByRole("button", { name: /2026T3.*10,18.*Dato, comprobado/ })).toBeVisible();
  await expect(page.locator("#route-text")).toContainText("Termina en el veredicto: Justificada");
  // From the keyboard, the details take the focus (they come after the toolbar in the page).
  await map.getByRole("button", { name: /2026T3.*10,18/ }).focus();
  await page.keyboard.press("Enter");
  const station = page.getByRole("region", { name: /^Dato/ });
  await expect(station).toBeFocused();
  await expect(station).toContainText("EPA452434");
  await expect(station).toContainText("Comprobada con la API del INE");
  // Zoom changes the scale; Esc closes the station's details, then the panel.
  const level = page.getByRole("toolbar", { name: "Ampliación del mapa" });
  const before = await level.textContent();
  await level.getByRole("button", { name: "Acercar" }).click();
  await expect(level).not.toHaveText(before ?? "");
  await page.keyboard.press("Escape");
  await expect(station).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(map).toBeHidden();

  await expect(page.getByRole("heading", { level: 2, name: "Fuentes" })).toBeVisible();
  const rows = page.getByRole("list", { name: "Fuentes" }).getByRole("listitem");
  const first = rows.filter({ hasText: "2026T3" });
  await expect(first).toContainText("EPA452434");
  await expect(first).toContainText("10,18");
  await expect(first).toContainText("Comprobada");
  await expect(rows.filter({ hasText: "2026T2" })).toContainText("Comprobada");
  await expect(page.getByTestId("notary-ok")).toHaveCount(2);
  await expect(first.getByRole("link", { name: /INEbase/ })).toHaveAttribute(
    "href",
    "https://www.ine.es/jaxiT3/Tabla.htm?t=65334",
  );
  await expect(first.getByRole("link", { name: /API/ })).toHaveAttribute(
    "href",
    /^https:\/\/servicios\.ine\.es\/wstempus\/js\/ES\/DATOS_SERIE\/EPA452434\?date=20260701/,
  );
  // The composer stays under the answer for the next claim, and the history lists this one.
  await expect(page.getByRole("textbox", { name: FOLLOW_UP })).toBeVisible();
  const history = page.getByRole("navigation", { name: "Historial" });
  await expect(history.getByRole("link", { name: /Justificada/ }).first()).toHaveAttribute("href", permalink);
  await expect(history.locator('a[aria-current="page"]')).toHaveAttribute("href", permalink);
});

test("the chosen operation is drawn when its tables are requested, before they arrive", async ({
  request,
  dictamen: permalink,
}) => {
  const id = permalink.split("/").pop() ?? "";
  // Every connection first replays all past events of the run.
  const body = await (await request.get(`/api/dictamenes/${id}/events`)).text();
  const events = body
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map(
      (line) =>
        JSON.parse(line.slice(6)) as {
          type: string;
          step?: { kind: string; tool?: string; nodes?: { id: string }[] };
        },
    );
  const steps = events.flatMap((e) => (e.type === "trail" && e.step ? [e.step] : []));
  const call = steps.findIndex(
    (s) =>
      s.kind === "tool_call" &&
      s.tool === "ine_select_multiple_tables" &&
      s.nodes?.some((n) => n.id === "op:EPA"),
  );
  const result = steps.findIndex((s) => s.kind === "tool_result" && s.tool === "ine_select_multiple_tables");
  expect(call).toBeGreaterThanOrEqual(0);
  expect(result).toBeGreaterThan(call);
  expect(steps[result]?.nodes?.some((n) => n.id === "op:EPA") ?? false).toBe(false);
});

test("a map cut by the view fades at the cut and names the operation it starts from", async ({
  page,
  dictamen: permalink,
}) => {
  await page.goto(permalink);
  await page.getByRole("button", { name: "Ver el mapa" }).click();
  const map = page.getByRole("group", { name: "Mapa del recorrido por el INE" });
  await expect(map).toBeVisible();
  const origin = page.getByRole("button", {
    name: /^Ver el origen del recorrido: Encuesta de Población Activa/,
  });
  await expect(origin).toBeHidden();
  const zoom = page
    .getByRole("toolbar", { name: "Ampliación del mapa" })
    .getByRole("button", { name: "Acercar" });
  for (let i = 0; i < 4; i++) await zoom.click();
  // Zoomed in around the centre, the operation at the top is off screen: the pinned label brings it back.
  await expect(origin).toBeVisible();
  await origin.click();
  await expect(origin).toBeHidden();
});

test("the permalink survives a reload and opens in a fresh visit", async ({
  page,
  browser,
  baseURL,
  dictamen: permalink,
}) => {
  expect(permalink).toMatch(/^\/d\//);
  await page.goto(permalink);
  await page.reload();
  const verdict = page.getByRole("region", { name: "Veredicto" });
  await expect(verdict).toContainText("Justificada");
  await expect(page.getByTestId("key-figure")).toHaveText("10,18");
  await expect(page.getByRole("list", { name: "Fuentes" })).toContainText("Comprobada");

  // Someone else opening the link sees the dictamen, but it does not enter their history: the
  // history belongs to each browser, and a fresh one has none.
  const visitor = await browser.newContext();
  try {
    const other = await visitor.newPage();
    await other.goto(`${baseURL}${permalink}`);
    await expect(other.getByRole("region", { name: "Veredicto" })).toContainText("Justificada");
    const theirs = other.getByRole("navigation", { name: "Historial" });
    await expect(theirs.getByRole("link")).toHaveCount(0);
    await expect(theirs).toContainText("Nada todavía");
  } finally {
    await visitor.close();
  }
});

test("a dictamen kept in this browser's history opens without a page reload", async ({
  page,
  dictamen: permalink,
}) => {
  // The history as this browser stored it after the claim above, with the reader's consent.
  await page.addInitScript((href) => {
    localStorage.setItem("jovellanos-storage-v1", "local");
    localStorage.setItem(
      "jovellanos-history-v1",
      JSON.stringify({
        v: 1,
        entries: [
          {
            id: href.slice(3),
            claim: "El paro ha bajado del 10 % este año",
            verdict: null,
            at: new Date().toISOString(),
          },
        ],
      }),
    );
  }, permalink);
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Privacidad" })).toBeHidden();
  await page.evaluate(() => {
    (window as unknown as { __same: boolean }).__same = true;
  });
  // Its verdict, unknown when it was stored, is filled in from the server.
  const entry = page
    .getByRole("navigation", { name: "Historial" })
    .getByRole("link", { name: /Justificada/ })
    .first();
  await expect(entry).toHaveAttribute("href", permalink);
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`${permalink}$`));
  await expect(page.getByRole("region", { name: "Veredicto" })).toContainText("Justificada");
  expect(await page.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true);
  // "Borrar mi historial" empties this browser's list, and can be undone for a few seconds.
  const history = page.getByRole("navigation", { name: "Historial" });
  await page.getByRole("button", { name: "Borrar mi historial" }).click();
  await expect(history.getByRole("link")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("jovellanos-history-v1"))).toBeNull();
  await history.getByRole("button", { name: "Deshacer" }).click();
  await expect(history.getByRole("link", { name: /Justificada/ })).toHaveAttribute("href", permalink);
  expect(await page.evaluate(() => localStorage.getItem("jovellanos-history-v1"))).toContain("justified");
});

test("the storage notice asks once, and 'No guardar' keeps no history", async ({ page }) => {
  await page.goto("/");
  // Nothing is written before the reader answers.
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  const notice = page.getByRole("region", { name: "Privacidad" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("DeepSeek");
  // Nothing takes the focus on load (no keyboard popping up on a phone): the first Tab reaches the
  // skip link, the next one the notice.
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Saltar al contenido" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(notice.getByRole("link", { name: "Más en el aviso" })).toBeFocused();
  await expect(notice.getByRole("button", { name: "Guardar historial" })).toBeVisible();
  await notice.getByRole("button", { name: "No guardar" }).click();
  await expect(notice).toBeHidden();
  // The theme is a setting the reader chooses by hand: it is kept even without consent.
  await page.getByRole("button", { name: "Cambiar al tema oscuro" }).click();
  expect((await page.evaluate(() => Object.keys(localStorage))).sort()).toEqual([
    "jovellanos-storage-v1",
    "jovellanos-theme",
  ]);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(notice).toBeHidden();
  // The choice can be changed later from "Privacidad".
  await page.getByRole("button", { name: "Privacidad" }).click();
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Ahora tu historial no se guarda");
  await notice.getByRole("button", { name: "Guardar historial" }).click();
  await expect(notice).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("jovellanos-storage-v1"))).toBe("local");
});

test("the notice page explains what Jovellanos is and is not", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("region", { name: "Privacidad" })
    .getByRole("link", { name: "Más en el aviso" })
    .click();
  await expect(page).toHaveURL(/\/aviso$/);
  await expect(page.getByRole("heading", { level: 1, name: "Aviso" })).toBeVisible();
  for (const title of [
    "Qué es",
    "Lo que dice un dictamen",
    "Tus afirmaciones",
    "Fuente",
    "Privacidad y datos",
    "El grabado",
  ])
    await expect(page.getByRole("heading", { level: 2, name: title, exact: true })).toBeVisible();
  await expect(page.getByRole("main")).toContainText(
    "No tiene relación con el Instituto Nacional de Estadística",
  );
  await expect(page.getByRole("main")).toContainText("Fuente: INE");
  // The privacy promises match the code: what this machine keeps, for how long, how to forget it,
  // and what the history holds (links to the reader's own dictámenes).
  const privacy = page.getByRole("region", { name: "Privacidad y datos" });
  await expect(privacy).toContainText("sin plazo de borrado");
  await expect(privacy).toContainText("data/jovellanos.db");
  await expect(privacy).toContainText("el enlace a su dictamen");
  await expect(privacy).not.toContainText("identificadores");
  // Where the text goes: the default provider's own policy and its location, then this
  // installation's provider as the server reports it (the offline demo here).
  await expect(privacy).toContainText("República Popular China, fuera de la Unión Europea");
  await expect(privacy.getByRole("link", { name: /política de privacidad/ })).toHaveAttribute(
    "href",
    "https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html",
  );
  await expect(privacy.getByTestId("provider")).toHaveText(
    "Esta instalación es la demostración sin conexión: el texto no se envía a ningún proveedor.",
  );
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Aviso" })).toBeVisible();
});

test("after a verdict the composer continues in a conversation of the reader's own: reasoning, then a new verification", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("jovellanos-storage-v1", "local"));
  await page.goto("/");
  await page.getByRole("button", { name: CLAIM }).click();
  await page.getByRole("button", { name: "Comprobar afirmación" }).click();
  await expect(page.getByRole("region", { name: "Veredicto" })).toContainText("Justificada", {
    timeout: 15_000,
  });
  const dictamen = new URL(page.url()).pathname;
  // Under the dictamen, the way to continue it.
  await expect(page.getByRole("button", { name: "Continuar la conversación" })).toBeVisible();

  // A question about what the figures mean opens the reader's conversation at /c/:id, its own
  // address: the dictamen stays as it was.
  const composer = page.getByRole("textbox", { name: FOLLOW_UP });
  await composer.fill("¿Eso significa que se vive mejor?");
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/c\/[A-Za-z0-9]+$/);
  const conversation = new URL(page.url()).pathname;
  // Reasoned over what was verified, labelled, no verdict.
  const reasoning = page.getByRole("article", { name: "Razonamiento sobre datos ya comprobados" });
  await expect(reasoning).toBeVisible();
  await expect(reasoning).toContainText("el INE no mide directamente «vivir mejor»");
  await expect(reasoning.getByTestId("verdict")).toHaveCount(0);
  await expect(composer).toBeFocused(); // the reply never takes the box from a reader who typed
  // Its references point at the figures the first dictamen verified, with their sources.
  const sources = reasoning.getByTestId("discuss-source");
  await expect(sources).toHaveCount(2);
  await expect(sources.first()).toContainText("EPA452434, 2026T3: 10,18");
  await expect(sources.first()).toContainText("Comprobada con la API del INE en «El paro ha bajado");
  await expect(sources.first().getByRole("link", { name: /API/ })).toHaveAttribute(
    "href",
    /^https:\/\/servicios\.ine\.es\/wstempus\/js\/ES\/DATOS_SERIE\/EPA452434\?date=20260701/,
  );
  await reasoning.getByRole("button", { name: "Ir a la fuente 1" }).click();
  await expect(sources.first()).toBeFocused();
  // The conversation links back to the dictamen alone.
  await expect(page.getByRole("link", { name: "Ver solo el dictamen" })).toHaveAttribute("href", dictamen);

  // A question that needs new data: a new verification inside the conversation, live, then its verdict.
  await composer.fill("¿Y en Andalucía?");
  await composer.press("Enter");
  await expect(page.getByText("El paro en Andalucía ha bajado del 10 % este año").first()).toBeVisible();
  await expect(page.getByTestId("live-trail")).toBeVisible();
  // The conversation takes no other message until that verification ends.
  await composer.fill("¿Por qué pasa?");
  await composer.press("Enter");
  await expect(page.locator("#claim-error")).toContainText("en curso");
  await composer.fill("");
  await expect(page.getByRole("region", { name: "Veredicto" })).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId("live-trail")).toHaveCount(0);
  // Its map is its own: the second "Ver el mapa" opens the panel.
  await page.getByRole("button", { name: "Ver el mapa" }).nth(1).click();
  await expect(page.getByRole("group", { name: "Mapa del recorrido por el INE" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Something Jovellanos does not do.
  await composer.fill("¿Qué tiempo hará mañana en Madrid?");
  await composer.press("Enter");
  await expect(page.getByRole("article", { name: "Fuera de lo que puedo comprobar" })).toContainText(
    "estadísticas oficiales del INE",
  );

  // The permalink brings the whole conversation back, in order; the history lists it once.
  await page.reload();
  await expect(reasoning).toBeVisible();
  await expect(page.getByRole("region", { name: "Veredicto" })).toHaveCount(2);
  await expect(page.getByRole("article", { name: "Fuera de lo que puedo comprobar" })).toBeVisible();
  const order = await page.evaluate(() =>
    [...document.querySelectorAll(".turn .msg.user .claim")].map((e) => e.textContent),
  );
  expect(order).toEqual([
    "¿Eso significa que se vive mejor?",
    "¿Y en Andalucía?",
    "¿Qué tiempo hará mañana en Madrid?",
  ]);
  // The history lists the conversation (the dictamen continued), once.
  const history = page.getByRole("navigation", { name: "Historial" });
  await expect(history.locator(`a[href="${conversation}"]`)).toHaveCount(1);
  await expect(history.locator(`a[href="${dictamen}"]`)).toHaveCount(0);
  // The dictamen itself is unchanged: no follow-ups under it, and a way back to this conversation.
  await page.goto(dictamen);
  await expect(page.getByRole("region", { name: "Veredicto" })).toHaveCount(1);
  await expect(page.getByRole("article", { name: "Razonamiento sobre datos ya comprobados" })).toHaveCount(0);
  await page.getByRole("button", { name: "Volver a tu conversación" }).click();
  await expect(page).toHaveURL(new RegExp(`${conversation}$`));
  // "Nueva verificación" leaves the conversation: the box checks claims again.
  await page.getByRole("link", { name: "Nueva verificación" }).first().click();
  await expect(page.getByRole("textbox", { name: "Afirmación que quieres comprobar" })).toBeVisible();
});

test("someone else opening a dictamen gets a conversation of their own", async ({
  browser,
  baseURL,
  dictamen: permalink,
  conversation,
}) => {
  const visitor = await browser.newContext();
  try {
    const other = await visitor.newPage();
    await other.route(
      (url) => !["127.0.0.1", "localhost"].includes(url.hostname),
      (route) => route.abort(),
    );
    await other.goto(`${baseURL}${permalink}`);
    await other.getByRole("button", { name: "Continuar la conversación" }).click();
    await expect(other).toHaveURL(/\/c\/[A-Za-z0-9]+$/);
    expect(new URL(other.url()).pathname).not.toBe(conversation);
    await expect(other.getByRole("region", { name: "Veredicto" })).toBeVisible();
    await expect(other.locator(".turn")).toHaveCount(0);
  } finally {
    await visitor.close();
  }
});

test("an unknown permalink says so", async ({ page }) => {
  await page.goto("/d/nope");
  await expect(page.getByRole("heading", { level: 1, name: "Ese dictamen no existe" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ir al inicio", exact: true })).toBeVisible();
});

test("the composer sends once, keeps what is typed while it sends, and drops a refusal once the text changes", async ({
  page,
  dictamen,
}) => {
  // A slow server: the claim takes a second to be accepted.
  let posts = 0;
  let refuse = false;
  await page.route("**/api/dictamenes", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts += 1;
    if (refuse)
      return route.fulfill({
        status: 429,
        contentType: "application/json",
        body: JSON.stringify({ error: "Demasiadas verificaciones seguidas." }),
      });
    await new Promise((r) => setTimeout(r, 1000));
    return route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ id: dictamen.slice(3) }),
    });
  });
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "Afirmación que quieres comprobar" });
  await input.fill(CLAIM);
  // Enter three times in a row (requestSubmit ignores the disabled button): one claim is sent.
  await input.press("Enter");
  await input.press("Enter");
  await input.press("Enter");
  await input.pressSequentially(" y algo más");
  await expect(page).toHaveURL(new RegExp(`${dictamen}$`));
  expect(posts).toBe(1);
  // What was typed while the claim was on its way is still in the box, without the claim it followed.
  await expect(page.getByRole("textbox", { name: FOLLOW_UP })).toHaveValue("y algo más");

  refuse = true;
  await page.goto("/");
  await input.fill(CLAIM);
  await input.press("Enter");
  const error = page.getByRole("alert").filter({ hasText: "Demasiadas verificaciones seguidas." });
  await expect(error).toBeVisible();
  await input.press("Backspace");
  await expect(error).toHaveCount(0);
});

test("the composer states its limits, marks a claim that is too long and shows why one is refused", async ({
  page,
}) => {
  await page.route("**/api/dictamenes", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 429,
          headers: { "retry-after": "120" },
          contentType: "application/json",
          body: JSON.stringify({ error: "Has llegado al máximo de verificaciones de hoy." }),
        })
      : route.continue(),
  );
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "Afirmación que quieres comprobar" });
  await expect(input).toHaveAccessibleDescription(/Entre 5 y 500 caracteres/);
  await input.fill("x".repeat(503));
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Quita 3 caracteres: el máximo es 500.")).toBeVisible();
  // Crossing the limit is announced once, not at every keystroke.
  await expect(page.getByRole("status").filter({ hasText: "Has pasado del máximo" })).toHaveCount(1);
  await input.fill(CLAIM);
  await expect(input).not.toHaveAttribute("aria-invalid", "true");
  await page.getByRole("button", { name: "Comprobar afirmación" }).click();
  // The server's reason and when to try again stay on screen and are announced.
  const error = page.getByRole("alert").filter({ hasText: "máximo de verificaciones" });
  await expect(error).toContainText("Podrás volver a intentarlo dentro de 2 minutos.");
  await expect(page.getByRole("button", { name: "Comprobar afirmación" })).toBeEnabled();
  await expect(error).toBeVisible();
});

async function onPhone(browser: Browser, visit: (page: Page) => Promise<void>) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await page.route(
      (url) => !["127.0.0.1", "localhost"].includes(url.hostname),
      (route) => route.abort(),
    );
    await visit(page);
    return await horizontalOverflow(page);
  } finally {
    await context.close();
  }
}

test("on a phone, 'Nueva verificación' in the drawer leaves the focus in the claim box", async ({
  browser,
  baseURL,
  dictamen,
}) => {
  await onPhone(browser, async (page) => {
    await page.goto(`${baseURL}${dictamen}`);
    await page.getByRole("button", { name: "Abrir historial" }).click();
    await page.getByRole("navigation", { name: "Historial" }).waitFor();
    await page.locator("#sidebar").getByRole("link", { name: "Nueva verificación" }).click();
    await expect(page.getByRole("textbox", { name: "Afirmación que quieres comprobar" })).toBeFocused();
  });
});

test("the history drawer does not survive a window grown to desktop width", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "Abrir historial" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(page.getByRole("button", { name: "Abrir historial" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.getByRole("navigation", { name: "Historial" })).toBeHidden();
});

test("an address the app cannot decode is a page that does not exist", async ({ page }) => {
  await page.goto("/d/%E0%A4%A");
  await expect(page.getByRole("heading", { level: 1, name: "Esta página no existe" })).toBeVisible();
});

test("on a wide screen the evidence sits beside the reasoning, and the map opens beside the answer until closed", async ({
  page,
  dictamen,
}) => {
  // 1440: the sources column is to the right of the ruling, not under it.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(dictamen);
  const ruling = page.getByRole("region", { name: "Veredicto" });
  await expect(ruling).toBeVisible();
  const sources = page.getByRole("heading", { level: 2, name: "Fuentes" });
  const [r, s] = [await ruling.boundingBox(), await sources.boundingBox()];
  expect(s?.x ?? 0).toBeGreaterThan((r?.x ?? 0) + (r?.width ?? 0) / 2);
  expect(s?.y ?? 0).toBeLessThan(900);
  const map = page.getByRole("group", { name: "Mapa del recorrido por el INE" });
  await expect(map).toBeHidden(); // under 1600 px the map waits to be asked for

  // 1680: the map opens by itself, without taking the focus from the page.
  await page.setViewportSize({ width: 1680, height: 1000 });
  await page.reload();
  await expect(map).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.closest("#investigacion") ?? null)).toBeNull();
  // Closed by the reader, it stays closed beside the next answers too; the focus goes to the
  // answer's own way to open it, since nothing opened it by hand.
  await page.getByRole("button", { name: "Cerrar el mapa" }).click();
  await expect(map).toBeHidden();
  await expect(page.getByRole("button", { name: "Ver el mapa" })).toBeFocused();
  await page.reload();
  await expect(ruling).toBeVisible();
  await expect(map).toBeHidden();
  // Opened by hand, it opens by itself again.
  await page.getByRole("button", { name: "Ver el mapa" }).click();
  await page.reload();
  await expect(map).toBeVisible();
});

test("station details opened during the run keep the focus as the map grows", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("jovellanos-storage-v1", "local"));
  await page.goto("/");
  await page.getByRole("button", { name: CLAIM }).click();
  await page.getByRole("button", { name: "Comprobar afirmación" }).click();
  await page.getByRole("button", { name: "Ver el mapa" }).click();
  const map = page.getByRole("group", { name: "Mapa del recorrido por el INE" });
  const first = map.getByRole("button", { name: /Encuesta de Población Activa/ });
  await first.focus();
  await page.keyboard.press("Enter");
  const details = page.getByRole("region", { name: /^Operación/ });
  await expect(details).toBeFocused();
  // The run goes on and every step redraws the map and its details: the focus stays in them.
  await expect(page.getByRole("region", { name: "Veredicto" })).toBeVisible({ timeout: 15_000 });
  await expect(details).toBeFocused();
  // Calculations are named in Spanish for screen readers: "Ir al cálculo A", never "a el".
  await expect(page.getByRole("button", { name: "Ir al cálculo A" })).toBeAttached();
});

test("a 375px phone gets no horizontal scroll on the home page", async ({ browser, baseURL }) => {
  const overflow = await onPhone(browser, async (page) => {
    await page.goto(`${baseURL}/`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
  expect(overflow).toBeLessThanOrEqual(0);
});

test("a 375px phone gets no horizontal scroll on the dictamen", async ({
  browser,
  baseURL,
  dictamen: permalink,
}) => {
  const overflow = await onPhone(browser, async (page) => {
    await page.goto(`${baseURL}${permalink}`);
    await expect(page.getByRole("region", { name: "Veredicto" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Fuentes" })).toBeVisible();
    // The history is a drawer and the map a full-screen sheet. Both are modal: focus stays inside
    // them, the page behind does not scroll, and Esc closes them.
    const staysIn = async (selector: string) => {
      for (let i = 0; i < 25; i++) {
        await page.keyboard.press("Tab");
        const inside = await page.evaluate(
          (sel) => document.activeElement === document.body || !!document.activeElement?.closest(sel),
          selector,
        );
        expect(inside).toBe(true);
      }
      expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe("hidden");
    };
    await page.getByRole("button", { name: "Abrir historial" }).click();
    await expect(page.getByRole("navigation", { name: "Historial" })).toBeVisible();
    await staysIn("#sidebar");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("navigation", { name: "Historial" })).toBeHidden();
    // Closing a modal gives the focus back to what opened it, not to <body>.
    await expect(page.getByRole("button", { name: "Abrir historial" })).toBeFocused();
    await page.getByRole("button", { name: "Ver el mapa" }).click();
    const map = page.getByRole("group", { name: "Mapa del recorrido por el INE" });
    await expect(map).toBeVisible();
    const box = await page.getByRole("complementary", { name: "Mapa" }).boundingBox();
    expect(box?.width).toBe(375);
    await staysIn("#investigacion");
    await page.keyboard.press("Escape");
    await expect(map).toBeHidden();
    await expect(page.getByRole("button", { name: "Ver el mapa" })).toBeFocused();
  });
  expect(overflow).toBeLessThanOrEqual(0);
});

test("a 375px phone gets no horizontal scroll on a conversation", async ({
  browser,
  baseURL,
  conversation,
}) => {
  const overflow = await onPhone(browser, async (page) => {
    await page.goto(`${baseURL}${conversation}`);
    await expect(
      page.getByRole("article", { name: "Razonamiento sobre datos ya comprobados" }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Veredicto" })).toHaveCount(2);
  });
  expect(overflow).toBeLessThanOrEqual(0);
});

test("no page scrolls sideways, and a page whose content fits has no scrollbar", async ({
  browser,
  baseURL,
  dictamen,
}) => {
  const sizes: [number, number][] = [
    [375, 812],
    [812, 375],
    [1024, 768],
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ];
  for (const [width, height] of sizes) {
    for (const firstVisit of [true, false]) {
      const context = await browser.newContext({
        viewport: { width, height },
        isMobile: width < 900,
        hasTouch: width < 900,
      });
      try {
        if (!firstVisit)
          await context.addInitScript(() => localStorage.setItem("jovellanos-storage-v1", "local"));
        const page = await context.newPage();
        const where = `${width}x${height}${firstVisit ? " first visit" : ""}`;
        await page.goto(`${baseURL}/`);
        await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
        const home = await page.evaluate(() => {
          const d = document.documentElement;
          const t = document.querySelector<HTMLTextAreaElement>("#claim");
          return {
            x: d.scrollWidth - d.clientWidth,
            y: d.scrollHeight - d.clientHeight,
            // One line in the box: it grows with the text, so it never shows its own scrollbar.
            box: t ? t.scrollHeight - t.clientHeight : -1,
            boxOverflow: t ? getComputedStyle(t).overflowY : "",
          };
        }, null);
        expect(home.x, `home ${where}`).toBeLessThanOrEqual(0);
        // The home page fits a desktop screen, with or without the storage notice.
        // The home page fits: neither the page nor any region of it scrolls (the rays included).
        if (height >= 720) {
          expect(home.y, `home ${where}`).toBeLessThanOrEqual(0);
          expect(await scrollers(page), `home ${where}`).toEqual([]);
        }
        expect(home.box, `composer ${where}`).toBeLessThanOrEqual(0);
        expect(home.boxOverflow).toBe("hidden");
        if (firstVisit) continue;
        for (const path of [dictamen, "/aviso"]) {
          await page.goto(`${baseURL}${path}`);
          await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached();
          expect(await horizontalOverflow(page), `${path} ${where}`).toBeLessThanOrEqual(0);
        }
      } finally {
        await context.close();
      }
    }
  }
});

/** Elements that scroll right now (an overflow that can scroll and content taller than the box). */
const scrollers = (page: Page) =>
  page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll<HTMLElement>("body *")]
      .filter((el) => {
        const s = getComputedStyle(el);
        const scrolls = el === document.documentElement || /(auto|scroll)/.test(s.overflowY);
        return scrolls && s.display !== "none" && el.scrollHeight > el.clientHeight + 1;
      })
      .map((el) => (el === document.documentElement ? "html" : `.${[...el.classList].join(".")}`)),
  );

test("a dictamen and a conversation have one scrollbar per region, with the map closed or open", async ({
  page,
  dictamen,
  conversation,
}) => {
  // The conversation column scrolls; the history list and a long station card may. Nothing else:
  // not the page as well, not the evidence column of each answer.
  const allowed = new Set([".center", ".hist", ".station-dock"]);
  for (const [width, height] of [
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const path of [dictamen, conversation]) {
      await page.goto(path);
      await expect(page.getByRole("region", { name: "Veredicto" }).first()).toBeVisible();
      for (const map of ["closed", "open"]) {
        if (
          map === "open" &&
          !(await page.getByRole("group", { name: "Mapa del recorrido por el INE" }).isVisible())
        )
          await page.getByRole("button", { name: "Ver el mapa" }).first().click();
        const found = await scrollers(page);
        expect(
          found.filter((s) => !allowed.has(s)),
          `${path} ${width}x${height}, map ${map}`,
        ).toEqual([]);
        expect(found, `${path} ${width}x${height}`).toContain(".center");
      }
    }
  }
});

test("opening the map keeps the reading place: the button stays under the pointer", async ({
  page,
  dictamen,
  conversation,
}) => {
  for (const [width, height] of [
    [1280, 800],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const path of [dictamen, conversation]) {
      await page.goto(path);
      const button = page.getByRole("button", { name: "Ver el mapa" }).first();
      await expect(button).toBeVisible();
      // A reader scrolls the column until the button sits at 60 % of the screen, then clicks it.
      await button.evaluate(
        (el, target) => {
          let scroller = el.parentElement;
          while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY))
            scroller = scroller.parentElement;
          scroller?.scrollBy(0, el.getBoundingClientRect().top - target);
        },
        Math.round(height * 0.6),
      );
      const before = await button.boundingBox();
      // A real mouse click at that spot: nothing (the docked box's fade included) is in the way.
      await page.mouse.click((before?.x ?? 0) + 8, (before?.y ?? 0) + 8);
      await expect(page.getByRole("group", { name: "Mapa del recorrido por el INE" })).toBeVisible();
      const after = await button.boundingBox();
      // The column reflows when the map takes its room; what the reader clicked stays where it was.
      expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0)), `${path} ${width}x${height}`).toBeLessThanOrEqual(
        2,
      );
      await page.getByRole("button", { name: "Cerrar el mapa" }).click();
    }
  }
});

test("the theme toggle switches to dark and the choice is remembered", async ({
  page,
  dictamen: permalink,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(permalink);
  await expect(page.getByRole("region", { name: "Veredicto" })).toBeVisible();
  const light = await luminance(page);
  await page.getByRole("button", { name: "Cambiar al tema oscuro" }).click();
  await expect(page.getByRole("button", { name: "Cambiar al tema claro" })).toBeVisible();
  const dark = await luminance(page);
  expect(dark).toBeLessThan(0.3);
  expect(light).toBeGreaterThan(0.6);
  await page.reload();
  await expect(page.getByRole("button", { name: "Cambiar al tema claro" })).toBeVisible();
  expect(await luminance(page)).toBeLessThan(0.3);
});

for (const scheme of ["light", "dark"] as const) {
  test(`no serious or critical accessibility violations (${scheme})`, async ({
    page,
    dictamen,
    conversation,
  }, info) => {
    // Reduced motion: nothing is mid-fade when contrast is measured, so no fixed waits are needed.
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const scanned: Record<string, string> = { home: "/", dictamen, conversation };
    for (const [name, path] of Object.entries(scanned)) {
      await page.goto(path);
      await expect(
        page
          .getByRole(
            name === "home" ? "heading" : "region",
            name === "home" ? { level: 1 } : { name: "Veredicto" },
          )
          .first(),
      ).toBeVisible();
      if (name === "conversation")
        await expect(
          page.getByRole("article", { name: "Razonamiento sobre datos ya comprobados" }),
        ).toBeVisible();
      // On the dictamen, the investigation panel is scanned open, map included, with a station
      // pinned: its sentences are marked in the answer and the labels off its route recede.
      if (name === "dictamen") {
        await page.getByRole("button", { name: "Ver el mapa" }).click();
        const map = page.getByRole("group", { name: "Mapa del recorrido por el INE" });
        await map.getByRole("button", { name: /2026T3.*10,18/ }).click();
        await expect(page.locator(".sentence.hit").first()).toBeVisible();
      }
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      const summary = violations.map((v) => `${v.impact} ${v.id} (${v.nodes.length}): ${v.help}`);
      await info.attach(`axe-${scheme}-${name}.txt`, {
        body: summary.join("\n") || "none",
        contentType: "text/plain",
      });
      if (summary.length > 0) console.log(`axe ${scheme} ${name}:\n${summary.join("\n")}`);
      const blocking = violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" ")}`));
      expect(blocking).toEqual([]);
    }
  });
}
