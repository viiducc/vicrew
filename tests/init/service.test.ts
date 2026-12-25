import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installService, removeService, type ServiceOpts } from "../../src/init/service";
import { installSystemd, renderUnit, unitFile } from "../../src/init/systemd";

const unit = {
  profile: "default",
  bunPath: "/home/x/.bun/bin/bun",
  cliPath: "/home/x/.vicrew/app/src/cli.ts",
  home: "/home/x",
  logDir: "/home/x/.vicrew/default/logs",
  path: ["/home/x/.bun/bin", "/usr/bin", "/usr/bin"],
};

function rig(platform: string, fail: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "vicrew-svc-"));
  const calls: string[] = [];
  const st = { running: false };
  const o: ServiceOpts = {
    profile: "default",
    bunPath: "/opt/bun/bun",
    cliPath: "/app/src/cli.ts",
    home,
    logDir: join(home, "logs"),
    platform,
    uid: 501,
    running: () => st.running,
    which: (c) => (c === "claude" ? "/opt/claude/claude" : null),
    runner: async (cmd) => {
      const line = cmd.join(" ");
      calls.push(line);
      const bad = Object.entries(fail).find(([k]) => line.includes(k));
      return bad ? { code: 1, stdout: "", stderr: bad[1] } : { code: 0, stdout: "", stderr: "" };
    },
  };
  return { o, st, calls, home };
}

test("the unit starts the daemon, restarts it after a failure and holds no token", () => {
  const u = renderUnit(unit);
  expect(u).toContain(
    'ExecStart="/home/x/.bun/bin/bun" "/home/x/.vicrew/app/src/cli.ts" "run" "--profile" "default"\n',
  );
  expect(u).toContain('Environment="PATH=/home/x/.bun/bin:/usr/bin"\n');
  expect(u).toContain("Restart=on-failure\n");
  expect(u).toContain("WantedBy=default.target\n");
  expect(u).not.toMatch(/TOKEN|ZALO/);
});

test("odd characters in a path stay characters", () => {
  const u = renderUnit({ ...unit, cliPath: '/a b/50%/$x/"q".ts' });
  expect(u).toContain('"/a b/50%%/$$x/\\"q\\".ts"');
});

test.if(Bun.which("systemd-analyze") !== null)("systemd accepts the unit", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-unit-"));
  const file = join(dir, "vicrew-default.service");
  writeFileSync(file, renderUnit({ ...unit, bunPath: process.execPath, logDir: dir }));
  const r = Bun.spawnSync(["systemd-analyze", "verify", file], { stderr: "pipe" });
  expect(r.stderr.toString()).not.toContain("vicrew-default.service");
  expect(r.exitCode).toBe(0);
});

test("on Linux it becomes a user service that also runs without a login", async () => {
  const r = rig("linux");
  expect(await installService(r.o)).toEqual({ ok: true });
  expect(readFileSync(unitFile(r.home, "default"), "utf8")).toContain("/opt/bun:/opt/claude:");
  expect(r.calls.slice(0, 3)).toEqual([
    "systemctl --user daemon-reload",
    "systemctl --user enable vicrew-default.service",
    "systemctl --user restart vicrew-default.service",
  ]);
  expect(r.calls[3]).toStartWith("loginctl enable-linger ");
  expect(await removeService(r.o)).toEqual({ ok: true });
  expect(r.calls).toContain("systemctl --user disable --now vicrew-default.service");
  expect(existsSync(unitFile(r.home, "default"))).toBe(false);
});

test("without the right to linger the owner is told the command; without a session, why", async () => {
  const a = rig("linux", { "enable-linger": "Access denied" });
  const o = { ...unit, home: a.home, logDir: a.o.logDir, runner: a.o.runner, user: "ann" };
  expect(await installSystemd(o)).toMatchObject({
    ok: true,
    note: expect.stringContaining("sudo loginctl enable-linger ann"),
  });
  const b = rig("linux", { "daemon-reload": "Failed to connect to bus: No medium found" });
  const r = await installService(b.o);
  expect(r.ok).toBe(false);
  expect(r.error).toContain("not through su");
});

test("macOS keeps launchd; other systems are refused", async () => {
  const r = rig("darwin");
  expect((await installService(r.o)).ok).toBe(true);
  const plist = join(r.home, "Library", "LaunchAgents", "dev.vicrew.default.plist");
  expect(existsSync(plist)).toBe(true);
  expect(await removeService(r.o)).toEqual({ ok: true });
  expect(existsSync(plist)).toBe(false);
  expect((await removeService(r.o)).ok).toBe(false);
  expect((await installService(rig("win32").o)).error).toContain("win32");
});

test("a daemon started in another way is not doubled, the own service may be installed again", async () => {
  for (const platform of ["darwin", "linux"]) {
    const r = rig(platform);
    r.st.running = true;
    expect((await installService(r.o)).ok).toBe(false);
    expect(r.calls).toEqual([]);
    r.st.running = false;
    await installService(r.o);
    r.st.running = true;
    expect((await installService(r.o)).ok).toBe(true);
  }
});

test("a service that cannot be stopped keeps its file", async () => {
  const r = rig("darwin", { bootout: "nope" });
  const plist = join(r.home, "Library", "LaunchAgents", "dev.vicrew.default.plist");
  mkdirSync(join(plist, ".."), { recursive: true });
  writeFileSync(plist, "x");
  r.st.running = true;
  expect(await removeService(r.o)).toEqual({ ok: false, error: "nope" });
  expect(existsSync(plist)).toBe(true);
});
