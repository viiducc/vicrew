import { expect, test } from "bun:test";
import { runSetup } from "../../src/init/setup";

type Over = Partial<Parameters<typeof runSetup>[1]>;
function deps(over: Over = {}) {
  const log: string[] = [];
  const d: Parameters<typeof runSetup>[1] = {
    wizard: async () => {
      log.push("wizard");
      return { ok: true, dir: "/d" };
    },
    doctor: async () => {
      log.push("doctor");
      return { ok: true, lines: ["✓ ok"] };
    },
    herdrPresent: () => {
      log.push("herdr?");
      return true;
    },
    office: async () => {
      log.push("office");
      return { ok: true, message: "installed" };
    },
    ...over,
  };
  return { d, log };
}
const io = { ask: async () => "", say: () => {} };

test("runSetup runs steps in the documented order", async () => {
  const { d, log } = deps();
  const r = await runSetup(io, d);
  expect(r.ok).toBe(true);
  expect(log).toEqual(["wizard", "doctor", "herdr?", "office"]);
  expect(r.steps.map((s) => s.status)).toEqual(["done", "done", "done"]);
});

test("runSetup stops at the first failed step and reports its hint", async () => {
  const { d, log } = deps({
    wizard: async () => {
      log0();
      return { ok: false };
    },
  });
  function log0() {}
  const r = await runSetup(io, d);
  expect(r.ok).toBe(false);
  expect(r.steps[0]?.status).toBe("failed");
  expect(r.steps[0]?.hint).toBeTruthy();
  expect(log).toEqual([]);
});

test("runSetup stops when doctor fails and includes the failing lines as hint", async () => {
  const { d, log } = deps({
    doctor: async () => ({ ok: false, lines: ["✓ a", "✗ gh not authenticated — run `gh auth login`"] }),
  });
  const r = await runSetup(io, d);
  expect(r.ok).toBe(false);
  expect(r.steps[1]?.hint).toContain("gh auth login");
  expect(log).not.toContain("office");
});

test("runSetup skips office install when Herdr is absent and still succeeds", async () => {
  const { d, log } = deps({ herdrPresent: () => false });
  const r = await runSetup(io, d);
  expect(r.ok).toBe(true);
  expect(r.steps[2]).toMatchObject({ name: "herdr-office", status: "skipped" });
  expect(log).not.toContain("office");
});

test("an office install failure does not fail the whole setup (it is optional)", async () => {
  const { d } = deps({ office: async () => ({ ok: false, message: "nope" }) });
  const r = await runSetup(io, d);
  expect(r.ok).toBe(true);
  expect(r.steps[2]?.status).toBe("failed");
});
