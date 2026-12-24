import { parseStyled, type Style } from "../../core/style";
import type { Card, Channel } from "./types";

const MAX = 2000;
const STYLES: Record<Style, string[]> = {
  bold: ["b"],
  good: ["b", "c_15a85f"],
  bad: ["b", "c_db342e"],
  warn: ["b", "c_f27806"],
};

/** Cuts on line ends where it can. `measure` is the length of a piece as the chat counts it. */
export function splitMessage(
  text: string,
  max = MAX,
  measure: (s: string) => number = (s) => s.length,
): string[] {
  const parts: string[] = [];
  let cur = "";
  let curSize = 0;
  let open = false; // a part is being built (cur may legitimately be "" for a blank line)
  const flush = () => {
    if (open) parts.push(cur);
    cur = "";
    open = false;
  };
  for (const line of text.split("\n")) {
    const size = measure(line);
    if (size > max) {
      flush();
      let piece = "";
      let used = 0;
      for (const ch of line) {
        const n = measure(ch);
        if (used + n > max) {
          parts.push(piece);
          piece = "";
          used = 0;
        }
        piece += ch;
        used += n;
      }
      if (piece) parts.push(piece);
      continue;
    }
    if (open && curSize + 1 + size > max) flush();
    curSize = open ? curSize + 1 + size : size;
    cur = open ? `${cur}\n${line}` : line;
    open = true;
  }
  flush();
  return parts;
}

export class ZaloNotifier implements Channel {
  readonly name = "zalo";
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

  split(text: string): string[] {
    return splitMessage(text);
  }

  /** Zalo has no buttons, so a card is its text and its link. */
  async sendCard(c: Card): Promise<{ ok: boolean; error?: string }> {
    return this.send([c.text, c.foot, c.url].filter(Boolean).join("\n\n"));
  }

  async send(text: string): Promise<{ ok: boolean; error?: string }> {
    try {
      for (const part of splitMessage(text)) {
        const { text: body, runs } = parseStyled(part);
        if (body.trim() === "") continue;
        const res = await this.f(`https://bot-api.zaloplatforms.com/bot${this.token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: this.chatId,
            text: body,
            ...(runs.length
              ? { text_styles: runs.map((r) => ({ start: r.start, len: r.len, st: STYLES[r.style] })) }
              : {}),
          }),
          signal: AbortSignal.timeout(20_000),
        });
        const reply = await res.text().catch(() => "");
        if (!res.ok)
          return { ok: false, error: this.redact(`zalo HTTP ${res.status}: ${reply.slice(0, 200)}`) };
        try {
          const j = JSON.parse(reply) as { ok?: boolean; description?: string; error_code?: number };
          if (j.ok === false)
            return {
              ok: false,
              error: this.redact(`zalo error ${j.error_code ?? "?"}: ${j.description ?? "unknown"}`),
            };
        } catch {
          /* a non-JSON 2xx body is treated as delivered */
        }
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: this.redact(e instanceof Error ? e.message : String(e)) };
    }
  }
}
