import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GuardedNotifier } from "../src/adapters/notify/guarded";
import type { Notifier } from "../src/adapters/notify/types";
import { AdapterUnavailable } from "../src/adapters/tracker/github";
import type { Tracker } from "../src/adapters/tracker/types";
import type { Vcs } from "../src/adapters/vcs/types";
import { runDoctor, runReport } from "../src/core/commands";
import { compose } from "../src/core/compose";
import { composeEvents } from "../src/core/compose-work";
import { loadProfile, type Profile } from "../src/core/config";
import { generateReport } from "../src/core/generate";
import { localDate } from "../src/core/schedule";
import { Store } from "../src/core/state";

const profile = {
  name: "t",
  timezone: "Asia/Ho_Chi_Minh",
  language: "vi",
  report: { time: "07:00" },
  notify: { channels: ["zalo"], dailyCap: 20 },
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

function eventsHome(): { home: string; dir: string } {
  const home = mkdtempSync(join(tmpdir(), "vicrew-cli-"));
  const dir = join(home, "p");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "vicrew.config.json"),
    JSON.stringify({
      name: "p",
      tracker: { type: "github", repo: "o/r" },
      vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
      events: { enabled: true },
    }),
  );
  writeFileSync(join(dir, "secrets.env"), "ZALO_BOT_TOKEN=x\nZALO_CHAT_ID=y\n");
  return { home, dir };
}

test("run starts the events job, and vicrew events leaves the work to a running daemon", async () => {
  const { home, dir } = eventsHome();
  const store = new Store(join(dir, "state.db"));
  store.setKv("lastReportDate", localDate(Date.now(), "Asia/Ho_Chi_Minh")); // so no report is sent
  store.close();
  const bin = mkdtempSync(join(tmpdir(), "vicrew-bin-"));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> "${bin}/calls"\necho crew\n`, { mode: 0o755 });
  const proc = Bun.spawn([process.execPath, "src/cli.ts", "run", "--profile", "p"], {
    env: { ...process.env, VICREW_HOME: home, PATH: `${bin}:${process.env.PATH}` },
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    for (let i = 0; i < 100 && !existsSync(join(bin, "calls")); i++) await Bun.sleep(30);
    expect(readFileSync(join(bin, "calls"), "utf8")).toContain("api user");
    const r = await runCli(["events", "--profile", "p"], home);
    expect(r.code).toBe(1);
    expect(r.err).toContain("already running");
  } finally {
    proc.kill();
    await proc.exited;
  }
});

test("events go to the chat itself, not through the shared daily cap", () => {
  const { dir } = eventsHome();
  const p = loadProfile(join(dir, "vicrew.config.json"));
  const c = compose(p, {}, dir);
  expect(c.channels.map((x) => x.name)).toEqual(["zalo"]);
  expect(c.channels[0]).not.toBeInstanceOf(GuardedNotifier);
  expect(composeEvents(p, c, () => {}).channels).toBe(c.channels);
});

test("run and doctor ask only for the secrets of the channels in use", async () => {
  const { home, dir } = eventsHome();
  const file = join(dir, "vicrew.config.json");
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), notify: { channels: ["discord"] } }),
  );
  writeFileSync(join(dir, "secrets.env"), "DISCORD_BOT_TOKEN=x\n");
  const r = await runCli(["run", "--profile", "p"], home);
  expect(r.code).toBe(78);
  expect(r.err).toContain("DISCORD_OWNER_ID, DISCORD_CHANNEL_ID");
  expect(r.err).not.toContain("ZALO");
  const asked: string[] = [];
  const d = await runDoctor({
    configPath: file,
    secretsPath: join(dir, "secrets.env"),
    dir,
    runner: async () => ({ code: 0, stdout: "ok", stderr: "" }),
    fetch: (async (u: string) => {
      asked.push(String(u));
      return new Response("{}");
    }) as unknown as typeof fetch,
  });
  const out = d.lines.join("\n");
  expect(out).toContain("DISCORD_OWNER_ID missing");
  expect(out).not.toContain("ZALO");
  expect(asked.filter((u) => u.includes("zalo"))).toEqual([]);
});

test("doctor checks the Discord token, the chat and that buttons can arrive", async () => {
  const { dir } = eventsHome();
  const file = join(dir, "vicrew.config.json");
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), notify: { channels: ["discord"] } }),
  );
  writeFileSync(
    join(dir, "secrets.env"),
    "DISCORD_BOT_TOKEN=T0KEN\nDISCORD_OWNER_ID=9\nDISCORD_CHANNEL_ID=77\n",
  );
  const doctor = async (answers: Record<string, Response>) => {
    const r = await runDoctor({
      configPath: file,
      secretsPath: join(dir, "secrets.env"),
      dir,
      runner: async () => ({ code: 0, stdout: "ok", stderr: "" }),
      fetch: (async (u: string) =>
        Object.entries(answers).find(([k]) => u.endsWith(k))?.[1] ??
        new Response("{}")) as unknown as typeof fetch,
    });
    return { ok: r.ok, out: r.lines.join("\n") };
  };
  const good = await doctor({});
  expect(good.ok).toBe(true);
  expect(good.out).toContain("Discord chat reachable");
  const refused = await doctor({ "/users/@me": new Response("{}", { status: 401 }) });
  expect(refused.ok).toBe(false);
  expect(refused.out).not.toContain("T0KEN");
  expect((await doctor({ "/channels/77": new Response("{}", { status: 404 }) })).out).toContain(
    "not reachable",
  );
  const elsewhere = await doctor({
    "/applications/@me": new Response('{"interactions_endpoint_url":"https://x"}'),
  });
  expect(elsewhere.out).toContain("clear the Interactions Endpoint URL");
});

test("doctor, with the chat on, sees a webhook that keeps numbers away from vicrew", async () => {
  const { dir } = eventsHome();
  const file = join(dir, "vicrew.config.json");
  const doctor = async (chat: boolean, info: () => Response) => {
    writeFileSync(
      file,
      JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), chat: { enabled: chat } }),
    );
    const asked: string[] = [];
    const r = await runDoctor({
      configPath: file,
      secretsPath: join(dir, "secrets.env"),
      dir,
      runner: async () => ({ code: 0, stdout: "ok", stderr: "" }),
      fetch: (async (u: string) => {
        asked.push(u);
        return u.endsWith("/getWebhookInfo") ? info() : new Response("{}");
      }) as unknown as typeof fetch,
    });
    return { ok: r.ok, out: r.lines.join("\n"), asked: asked.join() };
  };
  const set = () => new Response('{"ok":true,"result":{"url":"https://x"}}');
  const bad = await doctor(true, set);
  expect(bad.ok).toBe(false);
  expect(bad.out).toContain("webhook");
  expect((await doctor(true, () => new Response('{"ok":true,"result":{"url":""}}'))).ok).toBe(true);
  expect((await doctor(true, () => new Response("oops", { status: 500 }))).ok).toBe(true);
  const off = await doctor(false, set);
  expect(off.ok).toBe(true);
  expect(off.asked).not.toContain("getWebhookInfo");
});

test("doctor tells how full the memory is, how many lessons there are, and what reminders watch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-doc-"));
  const configPath = join(dir, "c.json");
  writeFileSync(configPath, JSON.stringify({ ...profile, reminders: { enabled: true } }));
  const run = () =>
    runDoctor({
      configPath,
      secretsPath: join(dir, "s.env"),
      dir,
      runner: async () => ({ code: 0, stdout: "", stderr: "" }),
      fetch: (async () => new Response("{}")) as unknown as typeof fetch,
    }).then((r) => r.lines.join("\n"));
  expect(await run()).toContain("memory: 0/2200 characters, 0 lessons");
  mkdirSync(join(dir, "knowledge"));
  writeFileSync(join(dir, "knowledge", "a.md"), "---\ntitle: a\naccepted: true\n---\n");
  writeFileSync(join(dir, "knowledge", "old.md"), "---\ntitle: b\n---\n");
  writeFileSync(join(dir, "MEMORY.md"), "- [M1] use bun\n");
  const out = await run();
  expect(out).toContain("memory: 14/2200 characters, 1 lesson (1 file not used: no `accepted: true`)");
  expect(out).toContain("reminders: o/r at 09:00");
  writeFileSync(join(dir, "MEMORY.md"), "- word\n".repeat(1000));
  expect(await run()).toMatch(/✗ .*MEMORY\.md/);
});
