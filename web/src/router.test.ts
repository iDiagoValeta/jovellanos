import { describe, expect, it } from "vitest";
import { matchRoute, type View } from "./router";

const view =
  (name: string): View =>
  () => ({ el: { name } as unknown as HTMLElement });
const home = view("home");
const dictamen = view("dictamen");
const notFound = view("notFound");
const routes = [
  { pattern: /^\/$/, view: home },
  { pattern: /^\/d\/([^/]+)\/?$/, view: dictamen },
];

describe("matching an address to a view", () => {
  it("finds the view and decodes its parameters", () => {
    expect(matchRoute("/", routes, notFound)).toEqual({ view: home, params: [] });
    expect(matchRoute("/d/a%20b", routes, notFound)).toEqual({ view: dictamen, params: ["a b"] });
  });

  it("answers an unknown address with the not-found view", () => {
    expect(matchRoute("/x/y", routes, notFound)).toEqual({ view: notFound, params: [] });
  });

  it("answers an address it cannot decode with the not-found view instead of throwing", () => {
    expect(matchRoute("/d/%E0%A4%A", routes, notFound)).toEqual({ view: notFound, params: [] });
  });
});
