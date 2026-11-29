import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export interface StaticFile {
  readonly body: Uint8Array;
  readonly type: string;
  readonly cache: string;
}

/**
 * Resolves a request path inside `root`. A path with a file extension that does not exist is a 404
 * (null); any other path is an SPA route and gets index.html (`/`, `/d/:id`, `/c/:id`).
 */
export async function resolveStatic(root: string, urlPath: string): Promise<StaticFile | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    // A malformed escape names no file: as an SPA route it gets the page, which says it does not exist.
    return extname(urlPath) === "" ? spaIndex(root) : null;
  }
  if (decoded.includes("\0") || decoded.split(/[/\\]/).includes("..")) return null;
  const relative = normalize(decoded).replace(/^([/\\])+/, "");
  const full = join(root, relative);
  if (full !== root && !full.startsWith(root + sep)) return null; // path traversal

  const file = await readIfFile(full);
  if (file) {
    const hashed = relative.startsWith(`assets${sep}`) || relative.startsWith("assets/");
    return {
      body: file,
      type: TYPES[extname(full).toLowerCase()] ?? "application/octet-stream",
      cache: hashed ? "public, max-age=31536000, immutable" : "no-cache",
    };
  }
  if (extname(relative) !== "") return null;
  return spaIndex(root);
}

async function spaIndex(root: string): Promise<StaticFile | null> {
  const index = await readIfFile(join(root, "index.html"));
  return index ? { body: index, type: TYPES[".html"] as string, cache: "no-cache" } : null;
}

async function readIfFile(path: string): Promise<Uint8Array | null> {
  try {
    if (!(await stat(path)).isFile()) return null;
    return await readFile(path);
  } catch {
    return null;
  }
}
