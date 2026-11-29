import type { Logger } from "../../../application/ports/index.js";

/** A logger that keeps what it receives, so tests can assert on internal failures. */
export class MemoryLogger implements Logger {
  readonly errors: { readonly message: string; readonly detail: unknown }[] = [];

  error(message: string, detail?: unknown): void {
    this.errors.push({ message, detail });
  }
}
