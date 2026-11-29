/**
 * Line colours, one per INE operation. The first operation of a map is drawn in ink (most maps have
 * a single line, and the interface keeps colour for the verdict and the agent's live activity); any
 * further operation takes the next restrained tone (--l1..--l5 in style.css). None of them is the
 * green, red or amber of a verdict, so a line is never mistaken for a ruling.
 */
export const LINE_COUNT = 6;

/**
 * Maps operation codes to palette slots in order of first appearance, so lines in one map are always
 * distinct and a live map keeps its colours while it grows. `ops` must be in that order.
 */
export function assignLines(ops: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const op of ops) if (!out.has(op)) out.set(op, out.size % LINE_COUNT);
  return out;
}
