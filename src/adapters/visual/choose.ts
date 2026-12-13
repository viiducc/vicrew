import { NoopVisual } from "./noop";
import { OscVisual } from "./osc";
import type { Visual } from "./types";

export function chooseVisual(o: {
  isTTY: boolean;
  env: Record<string, string | undefined>;
  write?: (s: string) => void;
}): Visual {
  const inHerdr = Boolean(o.env.HERDR || o.env.HC_TERMINAL_ID);
  if (o.isTTY || inHerdr) return new OscVisual(o.write ?? ((s) => void process.stdout.write(s)));
  return new NoopVisual();
}
