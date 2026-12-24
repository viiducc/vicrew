import type { Store } from "./state";

/** What the owner asked the work loop to do, from chat. The loop picks it up at its next tick. */
export type FixRequest = { repo: string; number: number; feedback: string };

const TAKE = "work:take";
const FIX = "work:fix";

export const takeRequests = (store: Store): number[] => JSON.parse(store.getKv(TAKE) || "[]") as number[];

export function requestTake(store: Store, ticket: number): void {
  const all = takeRequests(store);
  if (!all.includes(ticket)) store.setKv(TAKE, JSON.stringify([...all, ticket]));
}

export function dropTake(store: Store, ticket: number): void {
  store.setKv(TAKE, JSON.stringify(takeRequests(store).filter((n) => n !== ticket)));
}

export function fixRequest(store: Store): FixRequest | undefined {
  const raw = store.getKv(FIX);
  return raw ? (JSON.parse(raw) as FixRequest) : undefined;
}

/** A second request for the same PR before the first one ran adds to it. */
export function requestFix(store: Store, r: FixRequest): void {
  const before = fixRequest(store);
  const same = before?.repo === r.repo && before.number === r.number;
  store.setKv(FIX, JSON.stringify(same ? { ...r, feedback: `${before.feedback}\n\n${r.feedback}` } : r));
}

export const dropFix = (store: Store): void => store.setKv(FIX, "");
