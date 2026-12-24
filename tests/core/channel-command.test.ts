import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runChannel } from "../../src/core/channel-command";
import { loadProfile, loadSecrets } from "../../src/core/config";

const base = {
  name: "p",
  report: { time: "08:15" },
  notify: { type: "zalo", dailyCap: 12 },
  tracker: { type: "github", repo: "o/r" },
  vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
};
function rig(
  o: { answers?: string[]; secrets?: string; pair?: boolean; sendOk?: boolean; config?: object } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-ch-"));
  const configPath = join(dir, "vicrew.config.json");
  const secretsPath = join(dir, "secrets.env");
  writeFileSync(configPath, JSON.stringify(o.config ?? base));
  writeFileSync(secretsPath, o.secrets ?? "# mine\nZALO_BOT_TOKEN=z\nZALO_CHAT_ID=1\n", { mode: 0o600 });
  const said: string[] = [];
  const asked: string[] = [];
  const answers = [...(o.answers ?? [])];
  let code = "";
  const run = (...words: string[]) =>
    runChannel(words, {
      configPath,
      secretsPath,
      io: {
        ask: async (q) => {
          asked.push(q);
          return answers.shift() ?? "";
        },
        say: (s) => void said.push(s),
      },
      zalo: {
        getMe: async () => ({ ok: true }),
        waitForChatId: async (_t, c) => {
          code = c;
          return o.pair === false ? undefined : "new-chat";
        },
        send: async () => (o.sendOk === false ? { ok: false, error: "400" } : { ok: true }),
      },
      discord: {
        check: async () => ({ ok: true, invite: "https://discord.com/invite-link" }),
        pair: async (_t, c) => {
          code = c;
          return o.pair === false ? undefined : { ownerId: "9", channelId: "77" };
        },
        send: async () => (o.sendOk === false ? { ok: false, error: "50278" } : { ok: true }),
      },
    });
  return { run, said, asked, configPath, secretsPath, code: () => code };
}

test("add discord pairs, keeps every other setting and secret, and turns the chat on when asked", async () => {
  const r = rig({ answers: ["T0KEN", "y"] });
  expect(await r.run("add", "discord")).toBe(0);
  const p = loadProfile(r.configPath);
  expect(p.notify).toMatchObject({ channels: ["zalo", "discord"], dailyCap: 12 });
  expect(p.report.time).toBe("08:15");
  expect(p.chat.enabled).toBe(true);
  expect(loadSecrets(r.secretsPath)).toEqual({
    ZALO_BOT_TOKEN: "z",
    ZALO_CHAT_ID: "1",
    DISCORD_BOT_TOKEN: "T0KEN",
    DISCORD_OWNER_ID: "9",
    DISCORD_CHANNEL_ID: "77",
  });
  expect(readFileSync(r.secretsPath, "utf8")).toStartWith("# mine\n");
  expect(statSync(r.secretsPath).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(`${r.configPath}.bak`, "utf8"))).toEqual(base);
  const out = r.said.join("\n");
  expect(r.code()).toMatch(/^\d{6}$/);
  expect(out).toContain(r.code());
  expect(out).toContain("https://discord.com/invite-link");
  expect(out).toContain("Restart");
  expect(out).not.toContain("T0KEN");
});

test("a token already in secrets.env is not asked for; pairing again replaces the old pair", async () => {
  const r = rig({
    secrets: "DISCORD_BOT_TOKEN=T0KEN\nDISCORD_OWNER_ID=old\nZALO_BOT_TOKEN=z\nZALO_CHAT_ID=1\n",
    answers: [""],
  });
  expect(await r.run("add", "discord")).toBe(0);
  expect(r.asked.some((q) => /token/i.test(q))).toBe(false);
  expect(loadSecrets(r.secretsPath).DISCORD_OWNER_ID).toBe("9");
  expect(readFileSync(r.secretsPath, "utf8").match(/DISCORD_OWNER_ID/g)).toHaveLength(1);
  expect(loadProfile(r.configPath).chat.enabled).toBe(false);
});

test("without pairing, or when the bot cannot write to the chat, nothing changes", async () => {
  for (const o of [{ pair: false }, { sendOk: false }]) {
    const r = rig({ ...o, answers: ["T0KEN", "y"] });
    const before = [r.configPath, r.secretsPath].map((f) => readFileSync(f, "utf8"));
    expect(await r.run("add", "discord")).toBe(1);
    expect([r.configPath, r.secretsPath].map((f) => readFileSync(f, "utf8"))).toEqual(before);
    expect(existsSync(`${r.configPath}.bak`)).toBe(false);
  }
});

test("list and remove; the last channel stays", async () => {
  const r = rig({ config: { ...base, notify: { channels: ["zalo", "discord"] }, chat: { enabled: true } } });
  expect(await r.run("list")).toBe(0);
  expect(r.said.join("\n")).toContain("zalo, discord");
  expect(await r.run("remove", "discord")).toBe(0);
  const p = loadProfile(r.configPath);
  expect(p.notify.channels).toEqual(["zalo"]);
  expect(p.chat.enabled).toBe(true); // Zalo receives too
  expect(await r.run("remove", "zalo")).toBe(1);
  expect(await r.run("add", "pager")).toBe(1);
  expect(await r.run("remove", "discord")).toBe(1);
});

test("add zalo pairs an existing chat again, with a code, and can turn the chat on", async () => {
  const r = rig({ answers: ["y"], secrets: "# mine\nZALO_BOT_TOKEN=z\nZALO_CHAT_ID=1\nOTHER=x\n" });
  expect(await r.run("add", "zalo")).toBe(0);
  expect(r.asked.some((q) => /token/i.test(q))).toBe(false);
  expect(loadSecrets(r.secretsPath)).toEqual({ OTHER: "x", ZALO_BOT_TOKEN: "z", ZALO_CHAT_ID: "new-chat" });
  expect(loadProfile(r.configPath)).toMatchObject({
    notify: { channels: ["zalo"], dailyCap: 12 },
    chat: { enabled: true },
  });
  const out = r.said.join("\n");
  expect(out).toContain(r.code());
  expect(out).toMatch(/stop/i); // a running vicrew would take some of the messages
});

test("add zalo changes nothing when it does not work out", async () => {
  for (const o of [{ pair: false }, { sendOk: false }]) {
    const r = rig({ ...o, answers: ["", "y"] });
    const before = [r.configPath, r.secretsPath].map((f) => readFileSync(f, "utf8"));
    expect(await r.run("add", "zalo")).toBe(1);
    expect([r.configPath, r.secretsPath].map((f) => readFileSync(f, "utf8"))).toEqual(before);
  }
});

test("saying no for a second chat does not mute the first one", async () => {
  const on = { ...base, chat: { enabled: true } };
  const r = rig({ config: on, answers: ["T0KEN", ""] });
  expect(await r.run("add", "discord")).toBe(0);
  expect(loadProfile(r.configPath).chat.enabled).toBe(true);
  const alone = rig({ config: on, answers: [""] });
  expect(await alone.run("add", "zalo")).toBe(0);
  expect(loadProfile(alone.configPath).chat.enabled).toBe(false);
});
