import { expect, test } from "bun:test";
import { chooseVisual } from "../../src/adapters/visual/choose";
import { NoopVisual } from "../../src/adapters/visual/noop";
import { installOffice } from "../../src/adapters/visual/office";
import { OscVisual } from "../../src/adapters/visual/osc";
import type { Runner } from "../../src/util/exec";

test("OscVisual writes the exact escape sequence for each state", () => {
  const out: string[] = [];
  const v = new OscVisual((s) => out.push(s), "vicrew");
  for (const s of ["idle", "working", "done", "blocked", "error"] as const) v.setState("dev", s);
  expect(out).toEqual(
    ["idle", "working", "done", "blocked", "error"].map((s) => `\x1b]7501;state=${s}:app=vicrew\x1b\\`),
  );
});

test("NoopVisual writes nothing; chooseVisual picks Noop without a TTY/Herdr and Osc with one", () => {
  expect(new NoopVisual().setState()).toBeUndefined();
  expect(chooseVisual({ isTTY: false, env: {} })).toBeInstanceOf(NoopVisual);
  expect(chooseVisual({ isTTY: true, env: {} })).toBeInstanceOf(OscVisual);
  expect(chooseVisual({ isTTY: false, env: { HERDR: "1" } })).toBeInstanceOf(OscVisual);
});

function fakeFs(existing: string[] = []) {
  const files = new Set(existing);
  const copies: [string, string][] = [];
  return {
    exists: (p: string) => files.has(p),
    mkdirp: () => {},
    copy: (from: string, to: string) => {
      copies.push([from, to]);
    },
    copies,
  };
}

test("installOffice returns ok:false with instructions and runs nothing when Herdr is absent", async () => {
  const calls: string[][] = [];
  const runner: Runner = async (cmd) => {
    calls.push(cmd);
    return { code: 1, stdout: "", stderr: "" };
  };
  const r = await installOffice({
    runner,
    home: "/h",
    appHome: "/h/.config/herdr-app",
    vendorDir: "/h/.vicrew/vendor",
    fs: fakeFs(),
  });
  expect(r.ok).toBe(false);
  expect(r.message).toContain("install.sh");
  expect(r.message).toContain("Herdr.dmg");
  expect(calls).toEqual([]);
});

test("installOffice with Herdr present copies layout+mods, runs check then layout.switch, in order", async () => {
  const calls: string[][] = [];
  const runner: Runner = async (cmd) => {
    calls.push(cmd);
    return { code: 0, stdout: "", stderr: "" };
  };
  const fs = fakeFs(["/h/.config/herdr-app", "/h/.vicrew/vendor/herdr-office-layout/layouts/office.json"]);
  const r = await installOffice({
    runner,
    home: "/h",
    appHome: "/h/.config/herdr-app",
    vendorDir: "/h/.vicrew/vendor",
    fs,
  });
  expect(r.ok).toBe(true);
  const dests = fs.copies.map(([, to]) => to);
  expect(dests).toEqual([
    "/h/.config/herdr-app/layouts/office.json",
    "/h/.config/herdr-app/layouts/office.svg",
    "/h/.config/herdr-app/mods/office",
    "/h/.config/herdr-app/mods/office-peek",
  ]);
  const names = calls.map((c) => c.slice(0, 3).join(" "));
  const checkIdx = names.findIndex((n) => n.startsWith("herdr-app check"));
  const switchIdx = names.findIndex((n) => n.startsWith("herdr-app do layout.switch"));
  expect(checkIdx).toBeGreaterThanOrEqual(0);
  expect(switchIdx).toBeGreaterThan(checkIdx);
});

test("installOffice stops and reports when the mod check fails, without switching layout", async () => {
  const calls: string[][] = [];
  const runner: Runner = async (cmd) => {
    calls.push(cmd);
    return cmd[1] === "check"
      ? { code: 1, stdout: "", stderr: "bad mod" }
      : { code: 0, stdout: "", stderr: "" };
  };
  const fs = fakeFs(["/h/.config/herdr-app", "/h/.vicrew/vendor/herdr-office-layout/layouts/office.json"]);
  const r = await installOffice({
    runner,
    home: "/h",
    appHome: "/h/.config/herdr-app",
    vendorDir: "/h/.vicrew/vendor",
    fs,
  });
  expect(r.ok).toBe(false);
  expect(calls.some((c) => c.join(" ").includes("layout.switch"))).toBe(false);
});
