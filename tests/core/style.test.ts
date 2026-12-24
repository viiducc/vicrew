import { expect, test } from "bun:test";
import { cleanLine, truncate } from "../../src/core/format";
import { bold, parseStyled, plain, styled } from "../../src/core/style";

test("parseStyled gives the plain text and UTF-16 runs", () => {
  const s = `🗂️ ${bold("Tin mới")}\n${styled("bad", "chặn")} x`;
  expect(plain(s)).toBe("🗂️ Tin mới\nchặn x");
  expect(parseStyled(s).runs).toEqual([
    { start: 4, len: 7, style: "bold" },
    { start: 12, len: 4, style: "bad" },
  ]);
  expect(parseStyled(bold("cut").slice(0, -1)).runs).toEqual([{ start: 0, len: 3, style: "bold" }]);
});

test("text from outside cannot carry a style", () => {
  const evil = `a${bold("b")}c`;
  expect(truncate(evil, 10)).toBe("abc");
  expect(cleanLine(evil, 10)).toBe("abc");
  expect(parseStyled(bold(evil)).runs).toHaveLength(1);
});
