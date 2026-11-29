import type { Clock } from "../../../application/ports/index.js";

/** A clock that only moves when told to. */
export class FixedClock implements Clock {
  private current: number;

  constructor(start: Date | string = "2026-11-28T10:00:00.000Z") {
    this.current = new Date(start).getTime();
  }

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    this.current += ms;
  }
}
