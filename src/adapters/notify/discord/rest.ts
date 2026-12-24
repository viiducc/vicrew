const BASE = "https://discord.com/api/v10";
const MAX_RETRIES = 3;
const MAX_WAIT_S = 30;

export type Reply = { ok: boolean; status: number; data?: unknown; error?: string };

/** Calls to Discord's HTTP API: waits out rate limits and keeps the token out of every error. */
export class DiscordRest {
  private f: typeof fetch;
  private sleep: (ms: number) => Promise<void>;

  constructor(private o: { token: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }) {
    this.f = o.fetch ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get token(): string {
    return this.o.token;
  }

  private redact(s: string): string {
    return this.o.token ? s.split(this.o.token).join("<token>") : s;
  }

  async call(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<Reply> {
    // Discord returns the first message for a repeated nonce, so only then is a repeat harmless
    let networkRetries = (body as { nonce?: string } | undefined)?.nonce ? 1 : 0;
    for (let limited = 0; ; ) {
      let res: Response;
      let text: string;
      try {
        res = await this.f(BASE + path, {
          method,
          headers: { Authorization: `Bot ${this.o.token}`, "Content-Type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(20_000),
        });
        text = await res.text();
      } catch (e) {
        if (networkRetries-- > 0) continue;
        return { ok: false, status: 0, error: this.redact(e instanceof Error ? e.message : String(e)) };
      }
      let data: { message?: string; code?: number; retry_after?: number } | undefined;
      try {
        data = JSON.parse(text);
      } catch {
        /* an empty answer (204) or not JSON */
      }
      if (res.ok) return { ok: true, status: res.status, data };
      const wait = data?.retry_after ?? Number(res.headers.get("retry-after") ?? "1");
      if (res.status === 429 && limited < MAX_RETRIES && wait <= MAX_WAIT_S) {
        limited++;
        await this.sleep(Math.ceil(wait * 1000));
        continue;
      }
      const why = data?.message
        ? `${data.message}${data.code ? ` (${data.code})` : ""}`
        : text.slice(0, 200) || "no details";
      return { ok: false, status: res.status, error: this.redact(`discord HTTP ${res.status}: ${why}`) };
    }
  }
}
