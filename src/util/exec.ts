export type RunResult = { code: number; stdout: string; stderr: string };
export type Runner = (cmd: string[], opts?: { cwd?: string; timeoutMs?: number }) => Promise<RunResult>;

export const bunRunner: Runner = async (cmd, opts = {}) => {
  try {
    const proc = Bun.spawn(cmd, {
      cwd: opts.cwd,
      stdout: "pipe",
      stderr: "pipe",
      ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}),
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } catch (e) {
    return { code: 127, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
  }
};
