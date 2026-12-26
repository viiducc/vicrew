import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderAccess } from "../../src/core/access";
import { loadProfile, loadSecrets } from "../../src/core/config";
import { runWizard } from "../../src/init/wizard";

function harness(o: {
  sendOk?: boolean;
  meOk?: boolean;
  answers: string[];
  home?: string;
  chats?: string;
  act?: string;
}) {
  const home = o.home ?? mkdtempSync(join(tmpdir(), "vicrew-w-"));
  const said: string[] = [];
  const q = [...o.answers];
  const asked: string[] = [];
  let installed = 0;
  let code = "";
  let getMeCalls = 0;
  const deps = {
    env: { VICREW_HOME: home },
    zalo: {
      getMe: async () => {
        getMeCalls++;
        return o.meOk === false ? { ok: false, error: "bad token" } : { ok: true };
      },
      waitForChatId: async (_t: string, c: string) => {
        code = c;
        return "chat-1";
      },
      send: async () => (o.sendOk === false ? { ok: false, error: "nope" } : { ok: true }),
    },
    discord: {
      check: async () => ({ ok: true as const, invite: "https://discord.com/invite-link" }),
      pair: async () => ({ ownerId: "9", channelId: "77" }),
      send: async () => ({ ok: true }),
    },
    now: () => Date.UTC(2026, 11, 13, 1, 0, 0),
    installService: async () => {
      installed++;
    },
  };
  const io = {
    ask: async (question: string) => {
      asked.push(question);
      if (question.startsWith("Which chats?")) return o.chats ?? "";
      if (question.startsWith("Act and reply from Zalo?")) return o.act ?? "";
      return q.shift() ?? "";
    },
    say: (s: string) => {
      said.push(s);
    },
  };
  return {
    home,
    said,
    asked,
    deps,
    io,
    installed: () => installed,
    getMeCalls: () => getMeCalls,
    code: () => code,
  };
}
// profile, token, tracker repo, code repos, integration branch, report time, timezone, language,
// access for o/ba, o/app, o/api, confirm access, install the service?
const ANSWERS = [
  "demo",
  "TOKEN-1",
  "o/ba",
  "o/app, o/api",
  "develop",
  "",
  "",
  "",
  "comment",
  "write",
  "write",
  "",
  "no",
];

test("wizard writes secrets.env (0600) and a config that passes loadProfile", async () => {
  const h = harness({ answers: ANSWERS });
  const r = await runWizard(h.io, h.deps);
  expect(r.ok).toBe(true);
  const dir = join(h.home, "demo");
  expect(statSync(join(dir, "secrets.env")).mode & 0o777).toBe(0o600);
  expect(loadSecrets(join(dir, "secrets.env"))).toEqual({
    ZALO_BOT_TOKEN: "TOKEN-1",
    ZALO_CHAT_ID: "chat-1",
  });
  const p = loadProfile(join(dir, "vicrew.config.json"));
  expect(p.vcs.repos).toEqual(["o/app", "o/api"]);
  expect(p.timezone).toBe("Asia/Ho_Chi_Minh");
  expect(p.report.time).toBe("07:00");
});

test("wizard explains how to create the Zalo bot, step by step", async () => {
  const h = harness({ answers: ANSWERS });
  await runWizard(h.io, h.deps);
  const all = h.said.join("\n");
  expect(all).toContain("Zalo Bot Manager");
  expect(all).toContain("Tạo bot");
  expect(all).toContain("Bot Token");
});

test("wizard aborts without writing anything when the token is rejected", async () => {
  const h = harness({ answers: ANSWERS, meOk: false });
  expect((await runWizard(h.io, h.deps)).ok).toBe(false);
  expect(existsSync(join(h.home, "demo"))).toBe(false);
});

test("wizard aborts without writing when the test message fails", async () => {
  const h = harness({ answers: ANSWERS, sendOk: false });
  expect((await runWizard(h.io, h.deps)).ok).toBe(false);
  expect(existsSync(join(h.home, "demo", "secrets.env"))).toBe(false);
});

test("wizard installs the service only after an explicit yes", async () => {
  const no = harness({ answers: ANSWERS });
  await runWizard(no.io, no.deps);
  expect(no.installed()).toBe(0);
  const yes = harness({ answers: [...ANSWERS.slice(0, 12), "yes"] });
  await runWizard(yes.io, yes.deps);
  expect(yes.installed()).toBe(1);
});

test("an existing valid profile is detected first: no token prompt, nothing overwritten, ok", async () => {
  const h = harness({ answers: ANSWERS });
  await runWizard(h.io, h.deps);
  const file = join(h.home, "demo", "secrets.env");
  const before = readFileSync(file, "utf8");
  const again = harness({ home: h.home, answers: ["demo", ""] }); // profile name, then "no" to redoing it
  const r = await runWizard(again.io, again.deps);
  expect(r.ok).toBe(true);
  expect(again.getMeCalls()).toBe(0);
  expect(again.asked.some((q) => /token/i.test(q))).toBe(false);
  expect(readFileSync(file, "utf8")).toBe(before);
});

test("invalid profile names are re-asked (no path escape)", async () => {
  const h = harness({ answers: ["..", "demo", ...ANSWERS.slice(1)] });
  const r = await runWizard(h.io, h.deps);
  expect(r.ok).toBe(true);
  expect(r.dir).toBe(join(h.home, "demo"));
});

test("invalid time, timezone and language are re-asked instead of written", async () => {
  const h = harness({
    answers: [
      "demo",
      "TOKEN-1",
      "o/ba",
      "o/app",
      "develop",
      "7:00",
      "07:30",
      "GMT+7",
      "Asia/Tokyo",
      "english",
      "en",
      "comment",
      "write",
      "",
      "no",
    ],
  });
  const r = await runWizard(h.io, h.deps);
  expect(r.ok).toBe(true);
  const p = loadProfile(join(h.home, "demo", "vicrew.config.json"));
  expect(p.report.time).toBe("07:30");
  expect(p.timezone).toBe("Asia/Tokyo");
  expect(p.language).toBe("en");
});

test("a blank tracker repo is re-asked right away, keeping the token and chat id", async () => {
  const h = harness({
    answers: ["demo", "TOKEN-1", "", "o/ba", "o/app", "develop", "", "", "", "comment", "write", "", "no"],
  });
  const r = await runWizard(h.io, h.deps);
  expect(r.ok).toBe(true);
  expect(h.getMeCalls()).toBe(1);
});

test("security guide: chosen mode and tools are written to the config; default is off", async () => {
  const off = harness({ answers: ANSWERS });
  await runWizard(off.io, off.deps);
  expect(loadProfile(join(off.home, "demo", "vicrew.config.json")).security.mode).toBe("off");

  const h = harness({ answers: [...ANSWERS, "both", "gitleaks, semgrep", "medium"] });
  const r = await runWizard(h.io, h.deps);
  expect(r.ok).toBe(true);
  expect(loadProfile(join(h.home, "demo", "vicrew.config.json")).security).toEqual({
    mode: "both",
    tools: ["gitleaks", "semgrep"],
    failOn: "medium",
  });
  const all = h.said.join("\n");
  for (const t of ["trivy", "gitleaks", "semgrep", "mobsfscan"]) expect(all).toContain(t);
  expect(all).toContain("brew install");
});

test("security: invalid tool names are re-asked", async () => {
  const h = harness({ answers: [...ANSWERS, "local", "nmap", "trivy", ""] });
  await runWizard(h.io, h.deps);
  expect(loadProfile(join(h.home, "demo", "vicrew.config.json")).security.tools).toEqual(["trivy"]);
});

// scope answers come after the security answer ("off"): reviewer?, ...
const cfgOf = (h: ReturnType<typeof harness>) => loadProfile(join(h.home, "demo", "vicrew.config.json"));

test("scope: nothing automatic is switched on unless chosen: reviewer and work stay off and no summary is demanded", async () => {
  const h = harness({ answers: [...ANSWERS, "off"] });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  const c = cfgOf(h);
  expect(c.reviewer.enabled).toBe(false);
  expect(c.work.enabled).toBe(false);
});

test("scope: the reviewer is limited to the named repos, the crew's own MRs, and MRs opened from now on", async () => {
  const h = harness({
    answers: [...ANSWERS, "off", "yes", "o/app", "crew", "yes", "medium", "yes", "no", "no", "yes"],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  const c = cfgOf(h);
  expect(c.reviewer).toMatchObject({
    enabled: true,
    repos: ["o/app"],
    only: "crew",
    blockOn: "medium",
    approve: true,
    autoMerge: "off",
    autoMergeRepos: [],
  });
  expect(c.reviewer.since).toBe("2026-12-13T01:00:00.000Z");
  const all = h.said.join("\n");
  expect(all).toContain("o/app");
  expect(all).toMatch(/will NOT merge|never merge/i);
});

test("scope: 'all' is allowed only when typed, expands to the repos and is called out loudly; backlog can be included", async () => {
  const h = harness({
    answers: [...ANSWERS, "off", "yes", "all", "all", "no", "high", "no", "no", "no", "yes"],
  });
  await runWizard(h.io, h.deps);
  const c = cfgOf(h);
  expect(c.reviewer.repos).toEqual(["o/app", "o/api"]);
  expect(c.reviewer.only).toBe("all");
  expect(c.reviewer.since).toBeUndefined();
  expect(c.reviewer.approve).toBe(false);
  expect(h.said.join("\n")).toMatch(/ALL 2 repos/);
});

test("scope: auto-merge needs its own repo list (inside the review repos) and the word 'merge'", async () => {
  const ok = harness({
    answers: [
      ...ANSWERS,
      "off",
      "yes",
      "all",
      "crew",
      "yes",
      "medium",
      "yes",
      "yes",
      "o/api",
      "merge",
      "no",
      "yes",
    ],
  });
  await runWizard(ok.io, ok.deps);
  expect(cfgOf(ok).reviewer).toMatchObject({ autoMerge: "squash", autoMergeRepos: ["o/api"] });
  const noWord = harness({
    answers: [
      ...ANSWERS,
      "off",
      "yes",
      "all",
      "crew",
      "yes",
      "medium",
      "yes",
      "yes",
      "o/api",
      "ok",
      "no",
      "yes",
    ],
  });
  await runWizard(noWord.io, noWord.deps);
  expect(cfgOf(noWord).reviewer).toMatchObject({ autoMerge: "off", autoMergeRepos: [] });
});

test("scope: an unknown repo is re-asked, never accepted", async () => {
  const h = harness({
    answers: [...ANSWERS, "off", "yes", "o/zzz", "o/app", "crew", "yes", "medium", "yes", "no", "no", "yes"],
  });
  await runWizard(h.io, h.deps);
  expect(cfgOf(h).reviewer.repos).toEqual(["o/app"]);
});

test("scope: work loop needs repos, a ticket label (or an explicit 'any'), local paths, checks and a daily limit", async () => {
  const h = harness({
    answers: [...ANSWERS, "off", "no", "yes", "o/app", "", "/code/app", "bun test", "2", "", "", "no", "yes"],
  });
  await runWizard(h.io, h.deps);
  const c = cfgOf(h);
  expect(c.work).toMatchObject({
    enabled: true,
    repos: ["o/app"],
    onlyLabel: "crew-ok",
    repoPaths: { "o/app": "/code/app" },
    checks: ["bun test"],
    maxJobsPerDay: 2,
  });
  const any = harness({
    answers: [...ANSWERS, "off", "no", "yes", "o/app", "any", "/code/app", "", "3", "", "", "no", "yes"],
  });
  await runWizard(any.io, any.deps);
  expect(cfgOf(any).work.onlyLabel).toBeUndefined();
  expect(any.said.join("\n")).toMatch(/every open ticket/i);
});

test("scope: declining the final summary leaves all automation off", async () => {
  const h = harness({
    answers: [...ANSWERS, "off", "yes", "o/app", "crew", "yes", "medium", "yes", "no", "no", "no"],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(cfgOf(h).reviewer.enabled).toBe(false);
});

test("QA step: verification commands and a reference comparison are collected for the work loop", async () => {
  const h = harness({
    answers: [
      ...ANSWERS,
      "off",
      "no",
      "yes",
      "o/app",
      "",
      "/code/app",
      "bun test",
      "2",
      "",
      "npx playwright test e2e",
      "yes",
      "node ref.js",
      "node act.js",
      "yes",
    ],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  const v = cfgOf(h).verify;
  expect(v.enabled).toBe(true);
  expect(v.runs).toEqual([{ name: "qa", command: "npx playwright test e2e", timeoutSec: 900 }]);
  expect(v.compare).toMatchObject({ reference: "node ref.js", actual: "node act.js" });
  expect(h.said.join("\n")).toMatch(/evidence/i);
});

test("QA step: it is not even asked when the work loop is off", async () => {
  const h = harness({ answers: [...ANSWERS, "off"] });
  await runWizard(h.io, h.deps);
  expect(h.asked.some((q) => /verification/i.test(q))).toBe(false);
  expect(cfgOf(h).verify.enabled).toBe(false);
});

// access tests: answers up to the language, then `access` answers, then the rest
const HEAD = ["demo", "TOKEN-1", "o/ba", "o/app, o/api", "develop", "", "", ""];
const accessOf = (h: ReturnType<typeof harness>) => cfgOf(h).access;

test("access: all blank answers make every repo read, and reviewer and work are never offered", async () => {
  const h = harness({ answers: [...HEAD, "", "", "", "", "no", "off"] });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(accessOf(h)).toEqual({ "o/ba": "read", "o/app": "read", "o/api": "read" });
  expect(h.asked.some((q) => /reviewer|work loop/i.test(q))).toBe(false);
  const said = h.said.join("\n");
  expect(said).toMatch(/No code repo is above read/);
  expect(said).toMatch(/tracker needs comment access/); // both reasons are given
  expect(said).toMatch(/no code repo has write access/);
});

test("access: reviewer and work questions list only the repos the level allows", async () => {
  const h = harness({
    answers: [
      ...HEAD,
      "comment",
      "write",
      "read",
      "",
      "no",
      "off",
      "yes",
      "all",
      "crew",
      "yes",
      "medium",
      "yes",
      "no",
      "yes",
      "all",
      "",
      "/code/app",
      "",
      "3",
      "",
      "",
      "no",
      "yes",
    ],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  const c = cfgOf(h);
  expect(c.reviewer.repos).toEqual(["o/app"]);
  expect(c.work.repos).toEqual(["o/app"]);
  expect(h.asked.some((q) => q.includes("o/api") && /Review MRs|Work in which/.test(q))).toBe(false);
});

test("access: a comment-only repo gets the reviewer but no auto-merge and no work loop", async () => {
  const h = harness({
    answers: [
      ...HEAD,
      "comment",
      "comment",
      "read",
      "",
      "no",
      "off",
      "yes",
      "all",
      "crew",
      "yes",
      "medium",
      "yes",
      "yes",
    ],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(cfgOf(h).reviewer.repos).toEqual(["o/app"]);
  expect(h.asked.some((q) => /auto-merge|work loop/i.test(q))).toBe(false);
});

test("access: the work loop is not offered while the tracker is read", async () => {
  const h = harness({ answers: [...HEAD, "read", "write", "read", "", "no", "off", "no"] });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(h.asked.some((q) => /work loop/i.test(q))).toBe(false);
  expect(h.said.join("\n")).toMatch(/tracker needs comment/i);
});

test("access: an invalid level is asked again", async () => {
  const h = harness({ answers: [...HEAD, "", "banana", "write", "", "", "no", "off"] });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(accessOf(h)?.["o/app"]).toBe("write");
});

test("access: three invalid levels end setup with nothing written", async () => {
  const h = harness({ answers: [...HEAD, "x", "y", "z"] });
  expect((await runWizard(h.io, h.deps)).ok).toBe(false);
  expect(existsSync(join(h.home, "demo", "vicrew.config.json"))).toBe(false);
});

test("access: declining the confirmation asks again; the second set is saved", async () => {
  const h = harness({
    answers: [...HEAD, "write", "write", "write", "n", "read", "comment", "", "y", "no", "off"],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(accessOf(h)).toEqual({ "o/ba": "read", "o/app": "comment", "o/api": "read" });
});

test("access: three declined confirmations end setup with nothing written", async () => {
  const a = ["write", "write", "write", "n"];
  const h = harness({ answers: [...HEAD, ...a, ...a, ...a] });
  expect((await runWizard(h.io, h.deps)).ok).toBe(false);
  expect(existsSync(join(h.home, "demo", "vicrew.config.json"))).toBe(false);
});

test("access: a tracker that is also a code repo is asked once", async () => {
  const h = harness({
    answers: [
      "demo",
      "TOKEN-1",
      "o/app",
      "o/app, o/api",
      "develop",
      "",
      "",
      "",
      "write",
      "read",
      "",
      "no",
      "off",
    ],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(h.asked.filter((q) => q.includes("o/app read/comment/write")).length).toBe(1);
  expect(accessOf(h)).toEqual({ "o/app": "write", "o/api": "read" });
});

test("access: outside review logins are saved as work.review.authors", async () => {
  const h = harness({
    answers: [
      ...ANSWERS,
      "off",
      "no",
      "yes",
      "o/app",
      "",
      "/code/app",
      "",
      "3",
      "review-bot, other-bot",
      "",
      "no",
      "yes",
    ],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(cfgOf(h).work.review.authors).toEqual(["review-bot", "other-bot"]);
});

test("access: the summary shows the chosen levels", async () => {
  const h = harness({ answers: [...HEAD, "comment", "write", "read", "", "no", "off"] });
  await runWizard(h.io, h.deps);
  const out = h.said.join("\n");
  expect(out).toContain(renderAccess({ "o/ba": "comment", "o/app": "write", "o/api": "read" }));
});

test("access: the auto-merge question lists only write repos", async () => {
  const h = harness({
    answers: [
      ...[...HEAD, "comment", "write", "comment", "", "no", "off"],
      ...["yes", "all", "crew", "yes", "medium", "yes", "yes", "all", "merge", "no", "yes"],
    ],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  const prompt = h.asked.find((q) => q.startsWith("Auto-merge in which repos?"));
  expect(prompt).toContain("o/app");
  expect(prompt).not.toContain("o/api");
  expect(cfgOf(h).reviewer.repos).toEqual(["o/app", "o/api"]);
  expect(cfgOf(h).reviewer.autoMergeRepos).toEqual(["o/app"]);
});

test("access: a tracker that is also a code repo in another case is asked once", async () => {
  const h = harness({
    answers: [
      "demo",
      "TOKEN-1",
      "O/App",
      "o/app, o/api",
      "develop",
      "",
      "",
      "",
      "write",
      "read",
      "",
      "no",
      "off",
    ],
  });
  expect((await runWizard(h.io, h.deps)).ok).toBe(true);
  expect(h.asked.filter((q) => /o\/app read\/comment\/write/i.test(q)).length).toBe(1);
  expect(accessOf(h)).toEqual({ "O/App": "write", "o/api": "read" });
});

const EVENTS_Q = "Tell you in chat about new tickets, comments and reviews? [y/N]: ";
const WATCH_Q = "Watch which repos? (o/ba, o/app, o/api; blank = all): ";
const OFF = ["off", "no", "no"]; // scan mode, reviewer, work loop

test("events: asked in setup, off when left blank", async () => {
  const h = harness({ answers: [...ANSWERS, ...OFF, ""] });
  await runWizard(h.io, h.deps);
  expect(h.asked).toContain(EVENTS_Q);
  expect(h.asked).not.toContain(WATCH_Q);
  expect(cfgOf(h).events.enabled).toBe(false);
});

test("events: yes and blank watches every repo, without pinning the list", async () => {
  const h = harness({ answers: [...ANSWERS, ...OFF, "yes", ""] });
  await runWizard(h.io, h.deps);
  expect(h.asked).toContain(WATCH_Q);
  expect(cfgOf(h).events.enabled).toBe(true);
  expect(cfgOf(h).events.repos).toBeUndefined();
});

test("events: a list is saved, an unknown repo is asked again", async () => {
  const h = harness({ answers: [...ANSWERS, ...OFF, "yes", "o/typo", "O/App, o/api"] });
  await runWizard(h.io, h.deps);
  expect(h.asked.filter((q) => q === WATCH_Q)).toHaveLength(2);
  expect(cfgOf(h).events.repos).toEqual(["o/app", "o/api"]);
});

test("events: offered for read-only repos too", async () => {
  const h = harness({ answers: [...HEAD, "", "", "", "", "no", "off", "yes", ""] });
  await runWizard(h.io, h.deps);
  expect(cfgOf(h).events.enabled).toBe(true);
});

test("chats: Discord alone asks nothing about Zalo; both are saved together", async () => {
  // profile, Discord token, act from chat?, then the project answers
  const only = harness({ chats: "discord", answers: ["demo", "D-TOKEN", "y", ...ANSWERS.slice(2)] });
  expect((await runWizard(only.io, only.deps)).ok).toBe(true);
  expect(only.getMeCalls()).toBe(0);
  expect(only.said.join("\n")).not.toContain("Zalo Bot Manager");
  const dir = join(only.home, "demo");
  expect(loadProfile(join(dir, "vicrew.config.json"))).toMatchObject({
    notify: { channels: ["discord"] },
    chat: { enabled: true },
  });
  expect(loadSecrets(join(dir, "secrets.env"))).toEqual({
    DISCORD_BOT_TOKEN: "D-TOKEN",
    DISCORD_OWNER_ID: "9",
    DISCORD_CHANNEL_ID: "77",
  });
  const both = harness({
    chats: "zalo, discord",
    answers: ["demo", "TOKEN-1", "D-TOKEN", "", ...ANSWERS.slice(2)],
  });
  expect((await runWizard(both.io, both.deps)).ok).toBe(true);
  const p = loadProfile(join(both.home, "demo", "vicrew.config.json"));
  expect(p.notify.channels).toEqual(["zalo", "discord"]);
  expect(p.chat.enabled).toBe(false);
});

test("chats: Zalo is paired with a code, and acts only after a yes", async () => {
  const no = harness({ answers: ANSWERS });
  await runWizard(no.io, no.deps);
  expect(cfgOf(no).chat.enabled).toBe(false);
  expect(no.asked).toContain("Act and reply from Zalo? [y/N]: ");
  expect(no.code()).toMatch(/^\d{6}$/);
  expect(no.said.join("\n")).toContain(no.code());
  const yes = harness({ answers: ANSWERS, act: "y" });
  await runWizard(yes.io, yes.deps);
  expect(cfgOf(yes).chat.enabled).toBe(true);
  const both = harness({
    chats: "zalo, discord",
    act: "y",
    answers: ["demo", "TOKEN-1", "D-TOKEN", "", ...ANSWERS.slice(2)],
  });
  await runWizard(both.io, both.deps);
  expect(cfgOf(both).chat.enabled).toBe(true); // one yes is enough
});
