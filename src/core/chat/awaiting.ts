import type { ChannelName } from "../../adapters/notify/types";
import type { Store } from "../state";

const MINUTE = 60_000;
const REPLY_MS = 10 * MINUTE;
const LATE_MS = 60 * MINUTE; // after the wait: probably still meant as the reply, so it is asked

/** The reply whose text is awaited in a chat without buttons; `from` is when the owner asked for it. */
export type Awaited = { actionId: string; cardId: string; from: number };

const key = (channel: ChannelName) => `chat:awaiting:${channel}`;

export const setAwaited = (store: Store, channel: ChannelName, a?: Awaited): void =>
  store.setKv(key(channel), a ? JSON.stringify(a) : "");

/** `inTime`: the next text is posted without asking. */
export function awaitedAt(
  store: Store,
  channel: ChannelName,
  at: number,
): (Awaited & { inTime: boolean }) | undefined {
  const a = JSON.parse(store.getKv(key(channel)) || "null") as Awaited | null;
  const passed = a ? at - a.from : -1;
  return a && passed >= 0 && passed <= REPLY_MS + LATE_MS ? { ...a, inTime: passed <= REPLY_MS } : undefined;
}
