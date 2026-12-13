import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfile, loadSecrets } from "../../src/core/config";
import { runWizard } from "../../src/init/wizard";

function harness(o: { sendOk?: boolean; meOk?: boolean; answers: string[] }) {
  const home = mkdtempSync(join(tmpdir(), "vicrew-w-"));
  const said: string[] = [];
  const q = [...o.answers];
  let installed = 0;
  const deps = {
    env: { VICREW_HOME: home },
    zalo: {
      getMe: async () => (o.meOk === false ? { ok: false, error: "bad token" } : { ok: true }),
      waitForChatId: async () => "chat-1",
    },
    makeNotifier: () => ({
      send: async () => (o.sendOk === false ? { ok: false, error: "nope" } : { ok: true }),
    }),
    installLaunchd: async () => {
      installed++;
    },
  };
  const io = {
    ask: async () => q.shift() ?? "",
    say: (s: string) => {
      said.push(s);
    },
  };
  return { home, said, deps, io, installed: () => installed };
}
// token, profile, tracker repo, vcs repos, integration branch, report time, timezone, language, install launchd?
const ANSWERS = ["TOKEN-1", "demo", "o/ba", "o/app, o/api", "develop", "", "", "", "no"];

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
  const r = await runWizard(h.io, h.deps);
  expect(r.ok).toBe(false);
  expect(existsSync(join(h.home, "demo"))).toBe(false);
});

test("wizard aborts without writing when the test message fails", async () => {
  const h = harness({ answers: ANSWERS, sendOk: false });
  const r = await runWizard(h.io, h.deps);
  expect(r.ok).toBe(false);
  expect(existsSync(join(h.home, "demo", "secrets.env"))).toBe(false);
});

test("wizard installs launchd only after an explicit yes", async () => {
  const no = harness({ answers: ANSWERS });
  await runWizard(no.io, no.deps);
  expect(no.installed()).toBe(0);
  const yes = harness({ answers: [...ANSWERS.slice(0, 8), "yes"] });
  await runWizard(yes.io, yes.deps);
  expect(yes.installed()).toBe(1);
});

test("wizard does not overwrite existing secrets without confirmation", async () => {
  const h = harness({ answers: ANSWERS });
  await runWizard(h.io, h.deps);
  const file = join(h.home, "demo", "secrets.env");
  const before = readFileSync(file, "utf8");
  // second run: after the profile name the wizard asks to overwrite; "" means no
  const q2 = ["NEW-TOKEN", "demo", "", "o/ba", "o/app", "develop", "", "", "", "no"];
  const r = await runWizard({ ask: async () => q2.shift() ?? "", say: () => {} }, h.deps);
  expect(readFileSync(file, "utf8")).toBe(before);
  expect(r.ok).toBe(true);
});
