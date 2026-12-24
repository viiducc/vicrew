/**
 * Styles inside a message, kept as control characters so that text from GitHub can never contain them
 * (`truncate` and `cleanLine` remove control characters). Each channel turns them into its own formatting.
 * A style never spans lines, so a message can be split at any newline.
 */
export type Style = "bold" | "good" | "bad" | "warn"; // the last three are bold in green, red and orange

const START: Record<Style, string> = { bold: "\u0001", good: "\u0002", bad: "\u0003", warn: "\u0004" };
const END = "\u0005";
const KIND = new Map(Object.entries(START).map(([k, v]) => [v, k as Style]));

export const styled = (style: Style, s: string): string => `${START[style]}${plain(s)}${END}`;
export const bold = (s: string): string => styled("bold", s);

/** The text without marks, and where each style applies (UTF-16 offsets). An unclosed style ends with the text. */
export function parseStyled(s: string): {
  text: string;
  runs: { start: number; len: number; style: Style }[];
} {
  let text = "";
  const runs: { start: number; len: number; style: Style }[] = [];
  let open: { start: number; style: Style } | undefined;
  const close = () => {
    if (open && text.length > open.start) runs.push({ ...open, len: text.length - open.start });
    open = undefined;
  };
  for (const ch of s) {
    const style = KIND.get(ch);
    if (style) {
      close();
      open = { start: text.length, style };
    } else if (ch === END) close();
    else text += ch;
  }
  close();
  return { text, runs };
}

export const plain = (s: string): string => parseStyled(s).text;
