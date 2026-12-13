import { expect, test } from "bun:test";
import { loadProfile } from "../src/core/config";

test("shop example profile passes loadProfile with the pinned values", () => {
  const p = loadProfile("examples/shop/vicrew.config.json");
  expect(p.name).toBe("shop");
  expect(p.timezone).toBe("Asia/Ho_Chi_Minh");
  expect(p.language).toBe("vi");
  expect(p.report.time).toBe("07:00");
  expect(p.tracker).toEqual({
    type: "github",
    repo: "acme/shop-BA",
    claimLabel: "crew-doing",
    doneLabel: "done",
  });
  expect(p.vcs.repos).toEqual([
    "acme/shop-dealer-app",
    "acme/shop-admin",
    "acme/shop-backend",
  ]);
  expect(p.vcs.integrationBranch).toBe("develop");
});
