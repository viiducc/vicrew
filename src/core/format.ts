export type Lang = "vi" | "en";

export const shortRepo = (repo: string): string => repo.replace(/^[^/]+\//, "");
export const shortId = (id: string): string => (id.includes("#") ? id.slice(id.lastIndexOf("#")) : id);

export function truncate(s: string, max: number): string {
  const chars = [...s.replace(/\s+/g, " ").trim()];
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
}

export function capList<T>(xs: T[], max: number): { shown: T[]; more: number } {
  return { shown: xs.slice(0, max), more: Math.max(0, xs.length - max) };
}

export function formatDate(iso: string, lang: Lang): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m && lang === "vi" ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

export const bullet = (s: string, indent = 1): string => `${" ".repeat(indent)}• ${s}`;

export function groupBy<T>(xs: T[], key: (x: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return [...m.entries()];
}

// chat apps turn these into links even without a scheme
const BARE_LINK =
  /\b(?:www\.\S+|(?:[a-z0-9-]+\.)+(?:com|net|org|io|vn|dev|app|xyz|me|co|info|link|site|online|top|ly)\b(?:[/:?#]\S*)?)/g;

/** Untrusted Markdown as one plain line: words only, no links, no hidden characters, cut at a word. */
export function cleanLine(s: string, max: number): string {
  const line = s
    .replace(/<!--[\s\S]*?(-->|$)/g, " ")
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s*>.*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ")
    .replace(BARE_LINK, " ")
    .replace(/^\s*(#{1,6}|[-*+])\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
  const chars = [...line];
  if (chars.length <= max) return line;
  const cut = chars.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(chars[max - 1] === " " || space < 1 ? cut : cut.slice(0, space)).trimEnd()}…`;
}
