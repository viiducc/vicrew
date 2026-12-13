import { expect, test } from "bun:test";
import { localDate, localMinutes, shouldSendDailyReport } from "../../src/core/schedule";

const VN = "Asia/Ho_Chi_Minh";
const at = (h: number, m: number) => Date.UTC(2026, 11, 12, h - 7, m); // 2026-12-12 h:m in VN
const o = (extra = {}) => ({ tz: VN, time: "07:00", ...extra });

test("false before 07:00 local", () => expect(shouldSendDailyReport(at(6, 59), o())).toBe(false));
test("true at 07:00 and later same day", () => {
  expect(shouldSendDailyReport(at(7, 0), o())).toBe(true);
  expect(shouldSendDailyReport(at(15, 30), o())).toBe(true);
});
test("false after sent today", () =>
  expect(shouldSendDailyReport(at(8, 0), o({ lastSentDate: "2026-12-12" }))).toBe(false));
test("true next day", () =>
  expect(shouldSendDailyReport(at(7, 1) + 24 * 3600_000, o({ lastSentDate: "2026-12-12" }))).toBe(true));
test("uses profile tz, not machine tz", () => {
  // 23:30 UTC on 12-11 == 06:30 on 12-12 in VN (not yet); 00:30 UTC on 12-12 == 07:30 in VN (due)
  expect(shouldSendDailyReport(Date.UTC(2026, 11, 11, 23, 30), o())).toBe(false);
  expect(shouldSendDailyReport(Date.UTC(2026, 11, 12, 0, 30), o())).toBe(true);
  expect(localDate(Date.UTC(2026, 11, 11, 23, 30), VN)).toBe("2026-12-12");
  expect(localMinutes(Date.UTC(2026, 11, 12, 0, 30), VN)).toBe(7 * 60 + 30);
});

import { startOfLocalDay } from "../../src/core/schedule";

test("startOfLocalDay returns local midnight in the profile tz", () => {
  expect(startOfLocalDay(Date.UTC(2026, 11, 12, 3, 0), VN)).toBe(Date.UTC(2026, 11, 11, 17, 0));
  expect(startOfLocalDay(Date.UTC(2026, 11, 11, 23, 30), VN)).toBe(Date.UTC(2026, 11, 11, 17, 0));
});
