import { parseStyled } from "../../../core/style";

// a link is left alone, or its underscores would be escaped; it ends where Markdown could begin
const LINK = /(https?:\/\/[^\s<>*~|`\\]+)/;
const plain = (s: string) =>
  s
    .split(LINK)
    .map((part, i) => (i % 2 ? part : part.replace(/[\\*_~`|[\]<]/g, "\\$&")))
    .join("");

/** Our styles as Discord Markdown; everything else shows as plain characters. Discord has no text colours. */
export function toDiscord(styled: string): string {
  const { text, runs } = parseStyled(styled);
  let out = "";
  let at = 0;
  for (const r of runs) {
    out += plain(text.slice(at, r.start));
    out += `**${plain(text.slice(r.start, r.start + r.len))}**`;
    at = r.start + r.len;
  }
  out += plain(text.slice(at));
  return out.replace(/^(\s*(?:\*\*)?\s*)([#>-])/gm, "$1\\$2").replace(/^(\s*(?:\*\*)?\s*\d+)\./gm, "$1\\.");
}
