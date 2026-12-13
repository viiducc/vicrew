import { expect, test } from "bun:test";
import { formatSuggestions, suggestCi } from "../../src/adapters/scan/suggest";
import type { Runner } from "../../src/util/exec";

const runner: Runner = async (cmd) => {
  const url = cmd.join(" ");
  if (url.includes("o/has/contents"))
    return {
      code: 0,
      stdout: JSON.stringify([{ name: "ci.yml" }, { name: "vicrew-security.yml" }]),
      stderr: "",
    };
  if (url.includes("o/lacks/contents"))
    return { code: 0, stdout: JSON.stringify([{ name: "ci.yml" }]), stderr: "" };
  if (url.includes("o/nodir/contents")) return { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  return { code: 1, stdout: "", stderr: "gh: HTTP 500" };
};

test("suggestCi: present, missing, no workflows dir (missing) and gh failure (unknown)", async () => {
  const r = await suggestCi({ runner, repos: ["o/has", "o/lacks", "o/nodir", "o/boom"] });
  expect(r.map((x) => [x.repo, x.status])).toEqual([
    ["o/has", "present"],
    ["o/lacks", "missing"],
    ["o/nodir", "missing"],
    ["o/boom", "unknown"],
  ]);
});

test("suggestCi only reads (gh api GET), never writes", async () => {
  const seen: string[][] = [];
  await suggestCi({
    runner: async (c) => {
      seen.push(c);
      return { code: 0, stdout: "[]", stderr: "" };
    },
    repos: ["o/a"],
  });
  expect(
    seen.every((c) => c[0] === "gh" && c[1] === "api" && !c.includes("-X") && !c.includes("--method")),
  ).toBe(true);
});

test("formatSuggestions proposes the exact next step per repo and writes nothing itself", async () => {
  const r = await suggestCi({ runner, repos: ["o/lacks", "o/has", "o/boom"] });
  const t = formatSuggestions(r, "shop");
  expect(t).toContain("o/lacks");
  expect(t).toContain("vicrew scan --ci-init --dir <path to o/lacks> --profile shop");
  expect(t).toContain("open it as an MR");
  expect(t).toContain("o/has: already has");
  expect(t).toContain("o/boom: could not check");
});
