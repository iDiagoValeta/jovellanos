import type { IdGenerator } from "../../../application/ports/index.js";

/** "d1", "d2", ... for predictable ids in tests and the offline demo. */
export class SequentialIdGenerator implements IdGenerator {
  private n = 0;

  constructor(private readonly prefix = "d") {}

  next(): string {
    this.n += 1;
    return `${this.prefix}${this.n}`;
  }
}
