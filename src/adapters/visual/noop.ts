import type { Visual } from "./types";

export class NoopVisual implements Visual {
  setState(): void {}
}
