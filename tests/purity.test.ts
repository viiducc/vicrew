import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Spelled in pieces so this file does not contain the very names it forbids.
const FORBIDDEN = new RegExp(
  ["agri" + "pos", "ki" + "ot", "bloom" + "ra", "dimo" + "group", "duc" + "vi"].join("|"),
  "i",
);
const SKIP = new Set([".git", "node_modules", ".superpowers", "bun.lock", "assets"]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test("the repository contains no project-, company- or product-specific names", () => {
  const offenders = walk(".")
    .filter((f) => /\.(ts|json|md|sh|yml|svg)$/.test(f) || f.endsWith("LICENSE"))
    .filter((f) => FORBIDDEN.test(readFileSync(f, "utf8")));
  expect(offenders).toEqual([]);
});
