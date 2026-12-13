import type { AgentState, Visual } from "./types";

/** Reports status to Herdr through its OSC 7501 protocol: ESC ] 7501 ; state=<s> : app=<app> ESC \ */
export class OscVisual implements Visual {
  constructor(
    private write: (s: string) => void,
    private app = "vicrew",
  ) {}

  setState(_role: string, state: AgentState): void {
    this.write(`\x1b]7501;state=${state}:app=${this.app}\x1b\\`);
  }
}
