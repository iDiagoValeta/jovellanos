import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dateFromPeriod, IneApiLedger } from "./ledger.js";

const BASE = "https://servicios.ine.es/wstempus/js/ES";
const fixture = (name: string) =>
  readFileSync(new URL(`../../../../test/fixtures/${name}`, import.meta.url), "utf8");
const byDate = fixture("ledger_EPA452434_date.json");
const nult16 = fixture("ledger_EPA452434_nult16.json");

type Reply = Response | Error | ((url: string) => Response);
function fakeFetch(...replies: Reply[]) {
  const urls: string[] = [];
  const fn = (async (url: string | URL | Request) => {
    urls.push(String(url));
    const r = replies[Math.min(urls.length - 1, replies.length - 1)];
    if (r === undefined) throw new Error("no reply scripted");
    if (r instanceof Error) throw r;
    return typeof r === "function" ? r(String(url)) : r.clone();
  }) as typeof fetch;
  return { fn, urls };
}
const ok = (body: string) => new Response(body, { status: 200 });
const ledger = (f: typeof fetch) =>
  new IneApiLedger({ baseUrl: BASE, fetch: f, retryDelayMs: 1, timeoutMs: 200 });

describe("IneApiLedger.lookup", () => {
  it("fetches one observation by date and takes canonical metadata from the API", async () => {
    const { fn, urls } = fakeFetch(ok(byDate));
    const entry = await ledger(fn).lookup({
      seriesCode: "EPA452434",
      period: "2026T3",
      date: "2026-07-01",
      tableId: "65334",
    });
    expect(urls).toEqual([`${BASE}/DATOS_SERIE/EPA452434?date=20260701&det=2`]);
    expect(entry).toEqual({
      observation: {
        seriesCode: "EPA452434",
        seriesName: "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.",
        period: "2026T3",
        date: "2026-07-01",
        value: 10.18,
        unit: "Tasas",
        scale: "",
        tableId: "65334",
      },
      apiUrl: `${BASE}/DATOS_SERIE/EPA452434?date=20260701&det=2`,
      ineUrl: "https://www.ine.es/jaxiT3/Tabla.htm?t=65334",
    });
  });

  it("links to the series page when the table is unknown", async () => {
    const entry = await ledger(fakeFetch(ok(byDate)).fn).lookup({
      seriesCode: "EPA452434",
      period: "2026T3",
      date: "2026-07-01",
    });
    expect(entry?.ineUrl).toBe("https://www.ine.es/consul/serie.do?s=EPA452434&nult=100");
    expect(entry?.observation.tableId).toBeUndefined();
  });

  it("derives the date from the period label when the citation has none", async () => {
    for (const [period, date] of [
      ["2026T3", "20260701"],
      ["2026 t2", "20260401"],
      ["2025M10", "20251001"],
      ["2025S2", "20250701"],
      ["2011", "20110101"],
    ] as const) {
      const { fn, urls } = fakeFetch(ok(byDate));
      await ledger(fn).lookup({ seriesCode: "EPA452434", period });
      expect(urls).toEqual([`${BASE}/DATOS_SERIE/EPA452434?date=${date}&det=2`]);
    }
  });

  it("scans a window for labels whose date cannot be derived", async () => {
    const odd = nult16.replaceAll("2026T2", "2026Q2");
    const { fn, urls } = fakeFetch(ok(odd));
    const entry = await ledger(fn).lookup({ seriesCode: "EPA452434", period: "2026Q2" });
    expect(urls[0]).toContain("nult=100&det=2");
    expect(entry?.observation).toMatchObject({ period: "2026Q2", value: 9.87, date: "2026-04-01" });
    expect(
      await ledger(fakeFetch(ok(odd)).fn).lookup({ seriesCode: "EPA452434", period: "1999Q1" }),
    ).toBeNull();
    // The model may write the label with other case or spaces: it still finds the same observation.
    const loose = await ledger(fakeFetch(ok(odd)).fn).lookup({ seriesCode: "EPA452434", period: "2026 q2" });
    expect(loose?.observation).toMatchObject({ period: "2026Q2", value: 9.87 });
  });

  it("returns what the API answers for a date even if the period differs (the notary decides)", async () => {
    const entry = await ledger(fakeFetch(ok(byDate)).fn).lookup({
      seriesCode: "EPA452434",
      period: "2026T2",
      date: "2026-07-01",
    });
    expect(entry?.observation.period).toBe("2026T3");
  });

  it("returns null for 404, empty data, null values and unparseable bodies", async () => {
    const q = { seriesCode: "EPA452434", period: "2026T3", date: "2026-07-01" };
    expect(await ledger(fakeFetch(new Response("", { status: 404 })).fn).lookup(q)).toBeNull();
    expect(await ledger(fakeFetch(ok('{"COD":"EPA452434","Data":[]}')).fn).lookup(q)).toBeNull();
    const nullValue = byDate.replace(/"Valor":\s*10.18/, '"Valor": null');
    expect(await ledger(fakeFetch(ok(nullValue)).fn).lookup(q)).toBeNull();
    expect(await ledger(fakeFetch(ok("not json")).fn).lookup(q)).toBeNull();
  });

  it("retries once on 5xx and recovers", async () => {
    const { fn, urls } = fakeFetch(new Response("boom", { status: 502 }), ok(byDate));
    const entry = await ledger(fn).lookup({ seriesCode: "EPA452434", period: "2026T3", date: "2026-07-01" });
    expect(entry?.observation.value).toBe(10.18);
    expect(urls).toHaveLength(2);
  });

  it("treats a persistent 5xx as no data (INE answers unknown series with an HTML 500)", async () => {
    const { fn, urls } = fakeFetch(new Response("<html>500</html>", { status: 500 }));
    expect(await ledger(fn).lookup({ seriesCode: "NOPE123", period: "2026", date: "2026-01-01" })).toBeNull();
    expect(urls).toHaveLength(2);
  });

  it("throws when the API is unreachable after one retry", async () => {
    const { fn, urls } = fakeFetch(new Error("ECONNRESET"));
    await expect(
      ledger(fn).lookup({ seriesCode: "EPA452434", period: "2026T3", date: "2026-07-01" }),
    ).rejects.toThrow("unreachable");
    expect(urls).toHaveLength(2);
  });

  it("times out a hung request", async () => {
    const hang = (async (_url: unknown, init?: RequestInit) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      )) as typeof fetch;
    await expect(
      ledger(hang).lookup({ seriesCode: "EPA452434", period: "2026T3", date: "2026-07-01" }),
    ).rejects.toThrow();
  });

  it("never lets a model-written series code shape the URL", async () => {
    const { fn, urls } = fakeFetch(ok(byDate));
    expect(await ledger(fn).lookup({ seriesCode: "../SERIE/X?a=b", period: "2026T3" })).toBeNull();
    expect(urls).toEqual([]);
  });
});

describe("dateFromPeriod", () => {
  it("maps INE labels to the first day of the period", () => {
    expect(["2026", "2026T1", "2026T4", "2026M1", "2026M12", "2026S1", "2026S2"].map(dateFromPeriod)).toEqual(
      ["2026-01-01", "2026-01-01", "2026-10-01", "2026-01-01", "2026-12-01", "2026-01-01", "2026-07-01"],
    );
  });
  it("gives up on labels it does not know", () => {
    expect(["2026M13", "2026M0", "2026T5", "2026Q2", "T3", "hoy"].map(dateFromPeriod)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("IneApiLedger.history", () => {
  it("returns the last observations oldest first", async () => {
    const { fn, urls } = fakeFetch(ok(nult16));
    const points = await ledger(fn).history("EPA452434", 16);
    expect(urls).toEqual([`${BASE}/DATOS_SERIE/EPA452434?nult=16&det=2`]);
    expect(points).toHaveLength(16);
    expect(points[0]).toMatchObject({ period: "2022T4" });
    expect(points.at(-1)).toEqual({ period: "2026T3", date: "2026-07-01", value: 10.18 });
    expect([...points].sort((a, b) => a.date.localeCompare(b.date))).toEqual(points);
  });

  it("survives a NaN count and caps a huge one", async () => {
    const a = fakeFetch(ok(nult16));
    await ledger(a.fn).history("EPA452434", Number.NaN);
    expect(a.urls[0]).toContain("nult=16");
    const b = fakeFetch(ok(nult16));
    await ledger(b.fn).history("EPA452434", 1e9);
    expect(b.urls[0]).toContain("nult=100&");
    const c = fakeFetch(ok(nult16));
    await ledger(c.fn).history("EPA452434", 0);
    expect(c.urls[0]).toContain("nult=1&");
  });

  it("encodes the series code in the URL", async () => {
    const { fn, urls } = fakeFetch(ok(byDate));
    await ledger(fn).lookup({ seriesCode: "EPA452434", period: "2026T3", date: "2026-07-01" });
    expect(urls[0]).not.toMatch(/[ <>"]/);
  });

  it("returns an empty list for an unknown series", async () => {
    expect(await ledger(fakeFetch(new Response("", { status: 404 })).fn).history("EPA452434", 16)).toEqual(
      [],
    );
    expect(await ledger(fakeFetch(ok("{}")).fn).history("../x", 16)).toEqual([]);
  });
});
