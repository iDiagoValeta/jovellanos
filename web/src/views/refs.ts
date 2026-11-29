/**
 * Splits a sentence of the reasoning into plain text and references ([c1], [k1]). A reference keeps
 * the word before it and the punctuation after it in one unbreakable piece, so a line never starts
 * with ". Además" or leaves "[A]" alone at the start of the next line.
 */
export type Piece = { text: string } | { before: string; ref: string; after: string };

const REF = /\[([ck]\d+)\]/g;
/** Closing punctuation that belongs to the reference before it. */
const TRAILING = /^[.,;:!?…)\]»”"’]+/;

export function splitRefs(sentence: string, known: ReadonlySet<string>): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const m of sentence.matchAll(REF)) {
    const ref = m[1] as string;
    const at = m.index ?? 0;
    if (!known.has(ref)) continue;
    const text = sentence.slice(last, at);
    // The last word before the reference (and the space that separates them) joins it. A no-break
    // space is part of the word: tidy() writes "10,18\u00a0%", which must not split.
    const word = /([^ \t\n]+)[ \t\n]*$/.exec(text);
    const head = word ? text.slice(0, word.index) : text;
    if (head) out.push({ text: head });
    const rest = sentence.slice(at + m[0].length);
    const after = TRAILING.exec(rest)?.[0] ?? "";
    out.push({ before: word ? (word[1] as string) : "", ref, after });
    last = at + m[0].length + after.length;
  }
  if (last < sentence.length) out.push({ text: sentence.slice(last) });
  return out;
}
