// Image build helper: downloads a URL and writes it only if its digest matches the pinned one.
//   node fetch-verified.mjs <url> <sha256|sha512> <expected digest, hex or base64> <output file>
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const [url, algorithm, expected, output] = process.argv.slice(2);
if (!url || !["sha256", "sha512"].includes(algorithm) || !expected || !output) {
  console.error("usage: node fetch-verified.mjs <url> <sha256|sha512> <digest> <output>");
  process.exit(2);
}
const res = await fetch(url);
if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
const body = Buffer.from(await res.arrayBuffer());
const digest = createHash(algorithm).update(body);
const hex = /^[0-9a-f]+$/i.test(expected);
const actual = hex ? digest.digest("hex") : digest.digest("base64");
if (actual !== (hex ? expected.toLowerCase() : expected)) {
  throw new Error(`${url}: ${algorithm} mismatch (expected ${expected}, got ${actual})`);
}
writeFileSync(output, body);
