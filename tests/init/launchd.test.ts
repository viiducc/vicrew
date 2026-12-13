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
  expect(p).toContain("<key>KeepAlive</key><true/>");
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
