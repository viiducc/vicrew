import { GatewayRefused } from "../../adapters/notify/discord/gateway";
import { type ChatDeps, formFor, recoverActions, runAction } from "./actions";

const WAIT_MS = [5 * 60_000, 15 * 60_000];

/** Runs a listener for as long as the daemon runs. One that the chat refused is not tried again. */
export async function keepListening(
  name: string,
  run: () => Promise<void>,
  o: { signal: AbortSignal; sleep: (ms: number) => Promise<void>; log: (m: string) => void },
): Promise<void> {
  for (let n = 0; !o.signal.aborted; n++) {
    try {
      return await run();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (e instanceof GatewayRefused) return o.log(`${name}: not listening any more: ${why}`);
      o.log(`${name}: stopped listening, starting again later: ${why}`);
      await o.sleep(WAIT_MS[Math.min(n, WAIT_MS.length - 1)] as number);
    }
  }
}

/** Listens to every chat that can receive, until the signal aborts. */
export async function listen(d: ChatDeps, signal: AbortSignal): Promise<void> {
  await recoverActions(d).catch((e) =>
    d.log(`chat: unfinished actions not settled: ${e instanceof Error ? e.message : String(e)}`),
  );
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  await Promise.all(
    d.channels.map((c) =>
      keepListening(
        c.name,
        async () =>
          c.start?.(
            {
              form: (id) => formFor(d, id),
              onInput: async (i) => {
                if (i.kind === "text") await d.text?.({ ...i, channel: c.name });
                else await runAction(d, { ...i, channel: c.name });
              },
            },
            signal,
          ),
        { signal, sleep, log: d.log },
      ),
    ),
  );
}
