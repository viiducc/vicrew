function parts(nowMs: number, tz: string): Record<string, string> {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return Object.fromEntries(f.formatToParts(new Date(nowMs)).map((p) => [p.type, p.value]));
}

export function localDate(nowMs: number, tz: string): string {
  const p = parts(nowMs, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

export function localMinutes(nowMs: number, tz: string): number {
  const p = parts(nowMs, tz);
  return Number(p.hour) * 60 + Number(p.minute);
}

export function shouldSendDailyReport(
  nowMs: number,
  o: { tz: string; time: string; lastSentDate?: string },
): boolean {
  const [h, m] = o.time.split(":").map(Number) as [number, number];
  if (localMinutes(nowMs, o.tz) < h * 60 + m) return false;
  return o.lastSentDate !== localDate(nowMs, o.tz);
}

export function startOfLocalDay(nowMs: number, tz: string): number {
  const guess = Date.parse(`${localDate(nowMs, tz)}T00:00:00Z`);
  const p = parts(guess, tz);
  const localAsUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
  );
  return guess - (localAsUtc - guess);
}
