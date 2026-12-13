const BASE = "https://bot-api.zaloplatforms.com";

type ApiReply = { ok?: boolean; description?: string; error_code?: number; result?: unknown };

async function call(token: string, method: string, f: typeof fetch, body: unknown = {}): Promise<ApiReply> {
  const res = await f(`${BASE}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  return (await res.json().catch(() => ({}))) as ApiReply;
}

const redact = (s: string, token: string) => (token ? s.split(token).join("<token>") : s);

export async function getMe(
  token: string,
  f: typeof fetch = fetch,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await call(token, "getMe", f);
    return r.ok
      ? { ok: true }
      : { ok: false, error: redact(r.description ?? `error ${r.error_code ?? "?"}`, token) };
  } catch (e) {
    return { ok: false, error: redact(e instanceof Error ? e.message : String(e), token) };
  }
}

function chatIdOf(result: unknown): string | undefined {
  const items = Array.isArray(result) ? result : [result];
  for (const it of items) {
    const id = (it as { message?: { chat?: { id?: unknown } } } | undefined)?.message?.chat?.id;
    if (typeof id === "string" && id) return id;
  }
  return undefined;
}

export async function waitForChatId(
  token: string,
  o: {
    fetch?: typeof fetch;
    timeoutMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {},
): Promise<string | undefined> {
  const f = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = o.timeoutMs ?? 120_000;
  try {
    await call(token, "deleteWebhook", f); // getUpdates and webhook are mutually exclusive
  } catch {
    /* ignore: getUpdates below reports the real problem */
  }
  const start = now();
  while (now() - start < timeoutMs) {
    try {
      const r = await call(token, "getUpdates", f, { timeout: "5" });
      if (r.ok) {
        const id = chatIdOf(r.result);
        if (id) return id;
      }
    } catch {
      /* transient: retry */
    }
    await sleep(1000);
  }
  return undefined;
}
