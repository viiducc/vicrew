import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installLaunchd, renderPlist } from "../../src/init/launchd";

const o = {
  label: "dev.vicrew.default",
  bunPath: "/opt/homebrew/bin/bun",
  cliPath: "/Users/x/.vicrew/app/src/cli.ts",
  profile: "default",
  home: "/Users/x",
  logDir: "/Users/x/.vicrew/default/logs",
};

test("renderPlist has label, KeepAlive, absolute program arguments and no token", () => {
  const p = renderPlist(o);
  expect(p).toContain("<string>dev.vicrew.default</string>");
  expect(p).toContain("<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>");
  expect(p).toContain("<key>ThrottleInterval</key><integer>300</integer>");
  expect(p).toContain("<string>/opt/homebrew/bin/bun</string>");
  expect(p).toContain("<string>/Users/x/.vicrew/app/src/cli.ts</string>");
  expect(p).toContain("<string>run</string>");
  expect(p).toContain("/opt/homebrew/bin");
  expect(p).not.toMatch(/TOKEN|ZALO/);
});

test("installLaunchd writes the plist and bootstraps it via launchctl", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-la-"));
  const calls: string[][] = [];
  const r = await installLaunchd({
    ...o,
    agentsDir: dir,
    logDir: join(dir, "logs"),
    uid: 501,
    runner: async (cmd) => {
      calls.push(cmd);
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  expect(r.ok).toBe(true);
  const file = join(dir, "dev.vicrew.default.plist");
  expect(existsSync(file)).toBe(true);
  expect(readFileSync(file, "utf8")).toContain("dev.vicrew.default");
  expect(calls).toContainEqual(["launchctl", "bootstrap", "gui/501", file]);
});

test("installLaunchd retries bootstrap after bootout and reports a persistent failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-la-"));
  let bootstraps = 0;
  const flaky = async (cmd: string[]) => {
    if (cmd[1] === "bootstrap") {
      bootstraps++;
      return bootstraps < 2
        ? { code: 5, stdout: "", stderr: "Input/output error" }
        : { code: 0, stdout: "", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const ok = await installLaunchd({
    ...o,
    agentsDir: dir,
    logDir: join(dir, "l"),
    uid: 501,
    runner: flaky,
    sleep: async () => {},
  });
  expect(ok.ok).toBe(true);
  expect(bootstraps).toBe(2);
  const never = async (cmd: string[]) =>
    cmd[1] === "bootstrap"
      ? { code: 5, stdout: "", stderr: "Input/output error" }
      : { code: 0, stdout: "", stderr: "" };
  const bad = await installLaunchd({
    ...o,
    agentsDir: dir,
    logDir: join(dir, "l"),
    uid: 501,
    runner: never,
    sleep: async () => {},
  });
  expect(bad.ok).toBe(false);
  expect(bad.error).toContain("Input/output error");
});
