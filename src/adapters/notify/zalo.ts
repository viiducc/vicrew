import type { Notifier } from "./types";

const MAX = 2000;

export function splitMessage(text: string, max = MAX): string[] {
  const parts: string[] = [];
  let cur = "";
  let open = false; // a part is being built (cur may legitimately be "" for a blank line)
  const flush = () => {
    if (open) parts.push(cur);
    cur = "";
    open = false;
  };
  for (const line of text.split("\n")) {
    const chars = [...line];
    if (chars.length > max) {
      flush();
      for (let i = 0; i < chars.length; i += max) parts.push(chars.slice(i, i + max).join(""));
      continue;
    }
    if (open && [...cur].length + 1 + chars.length > max) flush();
    cur = open ? `${cur}\n${line}` : line;
    open = true;
  }
  flush();
  return parts;
}

export class ZaloNotifier implements Notifier {
  private token: string;
  private chatId: string;
  private f: typeof fetch;

  constructor(o: { token: string; chatId: string; fetch?: typeof fetch }) {
    this.token = o.token;
    this.chatId = o.chatId;
    this.f = o.fetch ?? fetch;
  }

  private redact(s: string): string {
    return this.token ? s.split(this.token).join("<token>") : s;
  }

  async send(text: string): Promise<{ ok: boolean; error?: string }> {
    try {
      for (const part of splitMessage(text)) {
        if (part.trim() === "") continue;
        const res = await this.f(`https://bot-api.zaloplatforms.com/bot${this.token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: this.chatId, text: part }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          return { ok: false, error: this.redact(`zalo HTTP ${res.status}: ${body.slice(0, 200)}`) };
        }
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: this.redact(e instanceof Error ? e.message : String(e)) };
    }
  }
}
