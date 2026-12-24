import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Notifier } from "../src/adapters/notify/types";
import { AdapterUnavailable } from "../src/adapters/tracker/github";
import type { Tracker } from "../src/adapters/tracker/types";
import type { Vcs } from "../src/adapters/vcs/types";
import { runDoctor, runReport } from "../src/core/commands";
import type { Profile } from "../src/core/config";
import { generateReport } from "../src/core/generate";
import { Store } from "../src/core/state";

const profile = {
  name: "t",
  timezone: "Asia/Ho_Chi_Minh",
  language: "vi",
  report: { time: "07:00" },
  notify: { type: "zalo", dailyCap: 20 },
  tracker: { type: "github", repo: "o/r" },
  vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
} as Profile;
const downTracker: Tracker = {
  listOpen: async () => {
    throw new AdapterUnavailable("tracker", "gh missing");
  },
  listClosedSince: async () => {
    throw new AdapterUnavailable("tracker", "gh missing");
  },
};
const downVcs: Vcs = {
  listOpenPrs: async () => {
    throw new AdapterUnavailable("vcs", "gh missing");
  },
  listMergedSince: async () => {
    throw new AdapterUnavailable("vcs", "gh missing");
  },
};
const NOW = Date.UTC(2026, 11, 12, 0, 30);

test("generateReport with gh failing still returns text containing the unavailable marker", async () => {
  const text = await generateReport(
    { profile, tracker: downTracker, vcs: downVcs, store: new Store(":memory:") },
    NOW,
  );
  expect(text).toContain("không lấy được dữ liệu");
  expect(text).toContain("Hôm qua");
  expect(text).toContain("Vướng mắc");
});

test("report --dry-run prints and does not call notifier; real run sends", async () => {
  let sent = 0;
  const notifier: Notifier = {
    send: async () => {
      sent++;
      return { ok: true };
    },
  };
  const deps = { profile, tracker: downTracker, vcs: downVcs, store: new Store(":memory:"), notifier };
  const printed: string[] = [];
  await runReport(deps, { dryRun: true, print: (s) => printed.push(s), now: NOW });
  expect(sent).toBe(0);
  expect(printed.join("\n")).toContain("Hôm nay");
  await runReport(deps, { dryRun: false, print: () => {}, now: NOW });
  expect(sent).toBe(1);
});

test("doctor lists every missing secret key by name, exits 1, never prints values", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-doc-"));
  const cfg = join(dir, "vicrew.config.json");
  writeFileSync(
    cfg,
    JSON.stringify({
      name: "t",
      tracker: { type: "github", repo: "o/r" },
      vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
    }),
  );
  const sec = join(dir, "secrets.env");
  writeFileSync(sec, "OTHER=topsecretvalue\n");
  const r = await runDoctor({
    configPath: cfg,
    secretsPath: sec,
    dir,
    runner: async () => ({ code: 0, stdout: "ok", stderr: "" }),
    fetch: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
  });
  const out = r.lines.join("\n");
  expect(r.ok).toBe(false);
  expect(out).toContain("ZALO_BOT_TOKEN");
  expect(out).toContain("ZALO_CHAT_ID");
  expect(out).not.toContain("topsecretvalue");
});

test("doctor reports a missing config file with a fix hint", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-doc-"));
  const r = await runDoctor({
    configPath: join(dir, "nope.json"),
    secretsPath: join(dir, "nope.env"),
    dir,
    runner: async () => ({ code: 1, stdout: "", stderr: "gh: not logged in" }),
    fetch: (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch,
  });
  expect(r.ok).toBe(false);
  expect(r.lines.join("\n")).toMatch(/vicrew setup|vicrew init/);
});

test("doctor does not create a missing profile directory and says so clearly", async () => {
  const { existsSync } = await import("node:fs");
  const dir = join(mkdtempSync(join(tmpdir(), "vicrew-doc-")), "absent");
  const r = await runDoctor({
    configPath: join(dir, "c.json"),
    secretsPath: join(dir, "s.env"),
    dir,
    runner: async () => ({ code: 0, stdout: "", stderr: "" }),
    fetch: (async () => new Response("{}")) as unknown as typeof fetch,
  });
  expect(existsSync(dir)).toBe(false);
  expect(r.lines.join("\n")).toContain("profile directory missing");
  expect(r.lines.join("\n")).not.toContain("not writable");
});

import { main } from "../src/cli";

async function runCli(argv: string[], home: string) {
  const prev = process.env.VICREW_HOME;
  process.env.VICREW_HOME = home;
  const errs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => {
    errs.push(a.join(" "));
  };
  try {
    return { code: await main(argv), err: errs.join("\n") };
  } finally {
    console.error = orig;
    if (prev === undefined) process.env.VICREW_HOME = undefined as unknown as string;
    else process.env.VICREW_HOME = prev;
  }
}

test("run: invalid config exits 78 with one clear line instead of a stack trace", async () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-cli-"));
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(home, "p"), { recursive: true });
  writeFileSync(join(home, "p", "vicrew.config.json"), JSON.stringify({ name: "p" }));
  const r = await runCli(["run", "--profile", "p"], home);
  expect(r.code).toBe(78);
  expect(r.err).toContain("vicrew doctor");
});

test("run: missing secrets exits 78 and names the missing keys", async () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-cli-"));
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(home, "p"), { recursive: true });
  writeFileSync(
    join(home, "p", "vicrew.config.json"),
    JSON.stringify({
      name: "p",
      tracker: { type: "github", repo: "o/r" },
      vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
    }),
  );
  const r = await runCli(["run", "--profile", "p"], home);
  expect(r.code).toBe(78);
  expect(r.err).toContain("ZALO_BOT_TOKEN");
  expect(r.err).toContain("ZALO_CHAT_ID");
});

test("--profile with a path-like name is refused", async () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-cli-"));
  for (const bad of ["..", "../x", "a/b"]) {
    const r = await runCli(["doctor", "--profile", bad], home);
    expect(r.code).toBe(1);
    expect(r.err).toContain("profile name");
  }
});

test("scan --ci-init writes a workflow with the profile's tools and never overwrites", async () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-cli-"));
  const repo = mkdtempSync(join(tmpdir(), "vicrew-repo-"));
  const { mkdirSync, existsSync, readFileSync } = await import("node:fs");
  mkdirSync(join(home, "p"), { recursive: true });
  writeFileSync(
    join(home, "p", "vicrew.config.json"),
    JSON.stringify({
      name: "p",
      tracker: { type: "github", repo: "o/r" },
      vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
      security: { mode: "ci", tools: ["gitleaks"], failOn: "high" },
    }),
  );
  const a = await runCli(["scan", "--ci-init", "--dir", repo, "--profile", "p"], home);
  expect(a.code).toBe(0);
  const f = join(repo, ".github", "workflows", "vicrew-security.yml");
  expect(existsSync(f)).toBe(true);
  expect(readFileSync(f, "utf8")).toContain("gitleaks");
  const b = await runCli(["scan", "--ci-init", "--dir", repo, "--profile", "p"], home);
  expect(b.code).toBe(1);
  expect(b.err).toContain("already exists");
});

test("scan with security off tells the user how to enable it", async () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-cli-"));
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(home, "p"), { recursive: true });
  writeFileSync(
    join(home, "p", "vicrew.config.json"),
    JSON.stringify({
      name: "p",
      tracker: { type: "github", repo: "o/r" },
      vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
    }),
  );
  const r = await runCli(["scan", "--profile", "p"], home);
  expect(r.code).toBe(0);
  expect(r.err).toContain("vicrew setup");
});

test("access set changes the profile's file", async () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-cli-"));
  const { mkdirSync, readFileSync } = await import("node:fs");
  mkdirSync(join(home, "p"), { recursive: true });
  const f = join(home, "p", "vicrew.config.json");
  writeFileSync(
    f,
    JSON.stringify({
      name: "p",
      tracker: { type: "github", repo: "o/tickets" },
      vcs: { type: "github", repos: ["o/app", "o/api"], integrationBranch: "develop" },
    }),
  );
  const r = await runCli(["access", "set", "o/api", "comment", "--profile", "p"], home);
  expect(r.code).toBe(0);
  expect(JSON.parse(readFileSync(f, "utf8")).access["o/api"]).toBe("comment");
});

test("events: when off, says how to turn them on and exits 0", async () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-cli-"));
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(home, "p"), { recursive: true });
  writeFileSync(
    join(home, "p", "vicrew.config.json"),
    JSON.stringify({
      name: "p",
      tracker: { type: "github", repo: "o/r" },
      vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
    }),
  );
  const r = await runCli(["events", "--profile", "p"], home);
  expect(r.code).toBe(0);
  expect(r.err).toContain('"events": { "enabled": true }');
});
