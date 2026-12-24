import type { WizardIO } from "./wizard";

export type SetupStep = { name: string; status: "done" | "skipped" | "failed"; hint?: string };

export type SetupDeps = {
  wizard(): Promise<{ ok: boolean; dir?: string }>;
  doctor(): Promise<{ ok: boolean; lines: string[] }>;
  herdrPresent(): boolean;
  office(): Promise<{ ok: boolean; message: string }>;
};

export async function runSetup(io: WizardIO, d: SetupDeps): Promise<{ ok: boolean; steps: SetupStep[] }> {
  const steps: SetupStep[] = [];

  const w = await d.wizard();
  if (!w.ok) {
    steps.push({
      name: "wizard",
      status: "failed",
      hint: "Setup was cancelled or the chat rejected the details. Fix and re-run `vicrew setup`.",
    });
    return { ok: false, steps };
  }
  steps.push({ name: "wizard", status: "done" });

  const doc = await d.doctor();
  io.say(doc.lines.join("\n"));
  if (!doc.ok) {
    const hint = doc.lines.filter((l) => l.startsWith("✗")).join("\n");
    steps.push({ name: "doctor", status: "failed", hint });
    io.say(`\nFix the items above, then re-run \`vicrew setup\` (it is safe to repeat).`);
    return { ok: false, steps };
  }
  steps.push({ name: "doctor", status: "done" });

  if (!d.herdrPresent()) {
    steps.push({
      name: "herdr-office",
      status: "skipped",
      hint: "Herdr is not installed. Install it from https://herdr.dev, open it once, then run `vicrew office install`.",
    });
    io.say("Skipping the Herdr office (Herdr not installed).");
  } else {
    const o = await d.office();
    steps.push(
      o.ok
        ? { name: "herdr-office", status: "done" }
        : { name: "herdr-office", status: "failed", hint: o.message },
    );
    io.say(o.message);
  }
  io.say("\nSetup finished. Check anytime with `vicrew doctor`, start with `vicrew run`.");
  return { ok: true, steps };
}
