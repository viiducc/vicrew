import { homedir } from "node:os";
import { join } from "node:path";

export function profileDir(name: string, env: Record<string, string | undefined> = process.env): string {
  return join(env.VICREW_HOME ?? join(homedir(), ".vicrew"), name);
}
