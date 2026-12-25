import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MAX_MEMORY = 2200;
export const MAX_ENTRY = 300;

export type Entry = { id: string; text: string };
export type Refusal = "empty" | "long" | "full" | "same" | "secret";
export type Added = { ok: true; entry: Entry } | { ok: false; why: Refusal };

const SECRETS = [
  /\b(gh[pousr]_|github_pat_|glpat-|sk-|xox[a-z]-|AKIA|AIza)[\w-]{10,}/,
  /\b\d{8,}:[\w-]{20,}/, // chat bots
  /[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}/, // three parts, as in a JWT
  /-----BEGIN /,
];

/** One line of plain words, or why it cannot be kept. */
export function checkEntry(
  raw: string,
): { ok: true; text: string } | { ok: false; why: "empty" | "secret" | "long" } {
  const text = raw
    .normalize("NFC")
    .replace(/[\n\r\t]/g, " ")
    .replace(/\p{C}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return { ok: false, why: "empty" };
  if (SECRETS.some((s) => s.test(text))) return { ok: false, why: "secret" };
  return text.length > MAX_ENTRY ? { ok: false, why: "long" } : { ok: true, text };
}

type Line = { raw: string; entry?: Entry };

/**
 * What the owner told vicrew to remember. It goes into every prompt, so it is short, and nothing but the
 * owner's own commands may write it. The file is read each time: an edit by hand counts at once.
 */
export class Memory {
  private file: string;

  constructor(private dir: string) {
    this.file = join(dir, "MEMORY.md");
  }

  /** `numbered` tells that a line got an id the file does not have yet. */
  private read(): { lines: Line[]; next: number; numbered: boolean } {
    const raw = existsSync(this.file) ? readFileSync(this.file, "utf8") : "";
    const all = raw.split(/\r?\n/);
    const counter = /^<!-- next: (\d+) -->$/;
    const ids = all.map((l) => Number(/^- \[M(\d+)\] /.exec(l)?.[1] ?? 0));
    let next = Math.max(1, Number(all.map((l) => counter.exec(l)?.[1]).find(Boolean) ?? 1));
    for (const n of ids) next = Math.max(next, n + 1);
    const used = new Set<string>();
    let numbered = false;
    const lines = all
      .filter((l) => !counter.test(l))
      .map((l): Line => {
        const m = /^- (?:\[(M\d+)\] )?(.*\S)\s*$/.exec(l);
        if (!m?.[2]) return { raw: l };
        // a line written by hand has no id, or a copied one
        const id = m[1] && !used.has(m[1]) ? m[1] : `M${next++}`;
        used.add(id);
        if (id !== m[1]) numbered = true;
        return { raw: `- [${id}] ${m[2]}`, entry: { id, text: m[2] } };
      });
    while (lines.at(-1)?.raw.trim() === "") lines.pop();
    return { lines, next, numbered };
  }

  private write(lines: Line[], next: number): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${[`<!-- next: ${next} -->`, ...lines.map((l) => l.raw)].join("\n")}\n`, {
      mode: 0o600,
    });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  /** Stores the ids it hands out, so a later edit by hand cannot move one to another line. */
  list(): Entry[] {
    const { lines, next, numbered } = this.read();
    if (numbered) this.write(lines, next);
    return lines.flatMap((l) => l.entry ?? []);
  }

  /** Characters used of `MAX_MEMORY`. */
  size(): number {
    return sizeOf(this.read().lines);
  }

  add(raw: string): Added {
    const checked = checkEntry(raw);
    if (!checked.ok) return checked;
    const { text } = checked;
    const { lines, next } = this.read();
    if (lines.some((l) => l.entry?.text.toLowerCase() === text.toLowerCase()))
      return { ok: false, why: "same" };
    const entry = { id: `M${next}`, text };
    const all = [...lines, { raw: `- [${entry.id}] ${text}`, entry }];
    if (sizeOf(all) > MAX_MEMORY) return { ok: false, why: "full" };
    this.write(all, next + 1);
    return { ok: true, entry };
  }

  remove(id: string): Entry | undefined {
    const { lines, next } = this.read();
    const gone = lines.find((l) => l.entry?.id === id.toUpperCase());
    if (!gone) return undefined;
    this.write(
      lines.filter((l) => l !== gone),
      next,
    );
    return gone.entry;
  }

  /** For a prompt. Cut only when the file was made too long by hand. */
  text(): string {
    return this.read()
      .lines.filter((l) => l.raw.trim())
      .map((l) => (l.entry ? `- ${l.entry.text}` : l.raw))
      .join("\n")
      .slice(0, MAX_MEMORY);
  }
}

const sizeOf = (lines: Line[]): number => lines.map((l) => l.raw).join("\n").length;

/** Shorter ones are ordinary words, which any text may hold. */
const MIN_QUOTE_WORDS = 3;

/** The text without what it quotes from the memory. Other words for the same thing are not found. */
export function hideMemory(text: string, memory: string): string {
  const quotes = memory
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l)) // a heading of a file edited by hand
    .map((l) =>
      l
        .normalize("NFC")
        .replace(/^\s*[-*]\s+/, "")
        .replace(/[\s.!?]+$/, "")
        .trim(),
    )
    .filter((l) => l.split(/\s+/).length >= MIN_QUOTE_WORDS)
    .sort((a, b) => b.length - a.length);
  let out = text.normalize("NFC");
  for (const q of quotes) {
    const words = q.split(/\s+/).map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${words.join("\\s+")}(?![\\p{L}\\p{N}])`, "giu"), "[…]");
  }
  return out;
}

export const quotesMemory = (text: string, memory: string): boolean =>
  hideMemory(text, memory) !== text.normalize("NFC");
