export type Lang = "vi" | "en";

export const shortRepo = (repo: string): string => repo.replace(/^[^/]+\//, "");
export const shortId = (id: string): string => (id.includes("#") ? id.slice(id.lastIndexOf("#")) : id);

export function truncate(s: string, max: number): string {
  const chars = [
    ...s
      .replace(/\s+/g, " ")
      .replace(/\p{Cc}/gu, "")
      .trim(),
  ];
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

// What chat apps turn into a link: any scheme, known endings even without a path, and any host or IP with a path.
const LINKS = [
  /(?<![\p{L}\p{N}])[a-z][a-z0-9+.-]*:\/\/\S*/giu,
  /(?<![\p{L}\p{N}])(?:www[.。．｡]\S+|(?:[\p{L}\p{N}-]+[.。．｡])+(?:com|net|org|io|vn|dev|app|xyz|me|co|info|link|site|online|top|ly|ai|ru|cn|uk|us|eu|gg|tv|cc|to|biz|shop|store|club|page|cloud|tech|pro|vip|click)(?![\p{L}\p{N}])(?:(?::\d+)?[/?#]\S*)?)/giu,
  /(?<![\p{L}\p{N}/._-])(?:[\p{L}\p{N}-]+[.。．｡])+\p{L}{2,}(?::\d+)?(?:\/|[?#]\S)\S*/gu,
  /(?<![\p{L}\p{N}.])\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\/\S*/gu,
];

/** Drops the parts of a Markdown text that GitHub does not show. */
export const dropHidden = (s: string): string =>
  s.replace(/[^\P{C}\n\t]/gu, "").replace(/<!--[\s\S]*?(-->|$)/g, " ");

/** Untrusted Markdown as one plain line: words only, no links, no hidden characters, cut at a word. */
export function cleanLine(s: string, max: number): string {
  let line = dropHidden(s)
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s*>.*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|[-*+])\s+/gm, "")
    .replace(/\*\*|__|`/g, "");
  // links go last: taking out anything else afterwards could put one back together
  for (const re of LINKS) line = line.replace(re, " ");
  line = line.replace(/\s+/g, " ").trim();
  const chars = [...line];
  if (chars.length <= max) return line;
  const cut = chars.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(chars[max - 1] === " " || space < 1 ? cut : cut.slice(0, space)).trimEnd()}…`;
}

/** A ticket or PR title for a message: without leading tags such as `[Bug]`, links or markup. */
export function cleanTitle(s: string, max: number): string {
  return cleanLine(s.replace(/^\s*(?:\[[^\]]{1,20}\](?!\()\s*)+/, ""), max) || cleanLine(s, max);
}

/** Like `cleanLine` for a text of several lines: keeps its paragraphs and lists. */
export function cleanText(s: string, max: number): string {
  const lines = s.split("\n").map((l) => {
    const item = /^\s*(?:[-*+•]|\d+[.)])\s+/.test(l);
    const words = cleanLine(l.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, ""), max);
    return item && words ? `• ${words}` : words;
  });
  const text = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length <= max ? text : `${text.slice(0, text.lastIndexOf(" ", max - 1))}…`;
}
