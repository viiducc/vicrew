import { ChatRefused } from "../refused";

export type SocketLike = {
  send(s: string): void;
  close(code?: number): void;
  onmessage: ((e: { data: string }) => void) | null;
  onclose: ((e: { code: number }) => void) | null;
  onerror: (() => void) | null;
};
export type GatewayNet = {
  connect?: (url: string) => SocketLike;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

const HOME = "wss://gateway.discord.gg";
const MAX_RESUMES = 3; // failures in a row after which a session is given up
const HELLO_TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 120_000; // Discord allows 1000 new sessions a day
const FATAL = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
const SESSION_LOST = new Set([1000, 1001, 4007, 4009]);

/** Discord told us not to connect again: trying later would not help. */
export class GatewayRefused extends ChatRefused {}

/** Stays connected until the signal aborts. Throws only when Discord says not to reconnect. */
export async function runGateway(
  o: {
    token: string;
    intents: number;
    signal: AbortSignal;
    log: (m: string) => void;
    onEvent: (type: string, data: unknown) => void;
  } & GatewayNet,
): Promise<void> {
  const connect = o.connect ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = o.random ?? Math.random;
  let session: { id: string; url: string } | undefined;
  let seq: number | null = null;
  let failures = 0;

  /** One connection, from open to close. Resolves with the close code. */
  const connection = () =>
    new Promise<number>((resolve) => {
      const ws = connect(`${session?.url ?? HOME}/?v=10&encoding=json`);
      let open = true;
      let greeted = false;
      let acked = true;
      const end = (code: number, closeWith?: number) => {
        if (!open) return;
        open = false;
        o.signal.removeEventListener("abort", stop);
        ws.onmessage = ws.onclose = ws.onerror = null;
        if (closeWith !== undefined) ws.close(closeWith);
        resolve(code);
      };
      const stop = () => end(1000, 1000);
      const send = (op: number, d: unknown) => ws.send(JSON.stringify({ op, d }));
      const beat = async (interval: number) => {
        await sleep(interval * random());
        while (open) {
          if (!acked) return end(4000, 4000); // the line is dead, for example after the computer slept
          acked = false;
          send(1, seq);
          await sleep(interval);
        }
      };
      o.signal.addEventListener("abort", stop);
      ws.onerror = () => {}; // a close always follows
      ws.onclose = (e) => end(e.code);
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data) as { op: number; d: unknown; s?: number; t?: string };
        if (typeof m.s === "number") seq = m.s;
        if (m.op === 10) {
          greeted = true;
          if (session) send(6, { token: o.token, session_id: session.id, seq });
          else
            send(2, {
              token: o.token,
              intents: o.intents,
              properties: { os: process.platform, browser: "vicrew", device: "vicrew" },
            });
          void beat((m.d as { heartbeat_interval: number }).heartbeat_interval);
        } else if (m.op === 11) acked = true;
        else if (m.op === 1) send(1, seq);
        else if (m.op === 7) end(4000, 4000);
        else if (m.op === 9) {
          if (!m.d) session = undefined;
          end(m.d ? 4000 : 4009, 4000);
        } else if (m.op === 0) {
          if (m.t === "READY") {
            const d = m.d as { session_id: string; resume_gateway_url: string };
            session = { id: d.session_id, url: d.resume_gateway_url };
            failures = 0;
          } else if (m.t === "RESUMED") failures = 0;
          else o.onEvent(m.t ?? "", m.d);
        }
      };
      void sleep(HELLO_TIMEOUT_MS).then(() => {
        if (!greeted) end(4000, 4000);
      });
    });

  while (!o.signal.aborted) {
    const code = await connection();
    if (o.signal.aborted) return;
    if (code === 4004) throw new GatewayRefused("discord refused the bot token");
    if (FATAL.has(code)) throw new GatewayRefused(`discord refused the connection (${code})`);
    // Discord asks for a random 1-5 seconds before a new session replaces an invalid one
    const wait = code === 4009 ? 1000 + random() * 4000 : Math.min(1000 * 2 ** failures, MAX_BACKOFF_MS);
    failures++;
    // the session's own address may be gone for good, so the main one is tried again after a while
    if (SESSION_LOST.has(code) || failures >= MAX_RESUMES) {
      session = undefined;
      seq = null;
    }
    if (failures > 1)
      o.log(`discord: connection lost (${code}), trying again in ${Math.round(wait / 1000)} s`);
    await sleep(wait);
  }
}
