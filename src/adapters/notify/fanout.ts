import type { ChannelName, Notifier } from "./types";

/** Sends to every channel. The owner is told once any of them took the message. */
export class FanOut implements Notifier {
  constructor(
    private targets: { name: ChannelName; to: Notifier }[],
    private log: (m: string) => void,
  ) {}

  async send(text: string): Promise<{ ok: boolean; error?: string }> {
    const sent = await Promise.all(
      this.targets.map(async ({ name, to }) => ({ name, ...(await to.send(text)) })),
    );
    const failed = sent.filter((r) => !r.ok);
    if (failed.length === sent.length)
      return { ok: false, error: failed.map((r) => `${r.name}: ${r.error ?? "unknown error"}`).join("; ") };
    for (const r of failed) this.log(`${r.name}: message not sent: ${r.error ?? "unknown error"}`);
    return { ok: true };
  }
}
