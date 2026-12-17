import { describe, it } from "vitest";

import { RuntimeViolationGuard } from "../RuntimeViolationGuard.ts";

class FakePage {
  public initScripts = 0;
  protected listener?: (message: { type(): string; text(): string }) => void;

  public url() {
    return "http://localhost/projects/acme/quests";
  }

  public async addInitScript() {
    this.initScripts++;
  }

  public on(_event: "console", listener: FakePage["listener"]) {
    this.listener = listener;
  }

  public log(text: string) {
    this.listener?.({ type: () => "error", text: () => text });
  }
}

describe("RuntimeViolationGuard", () => {
  it("passes a page with no violation", async ({ expect }) => {
    const guard = new RuntimeViolationGuard();
    const page = new FakePage();
    await guard.install(page);
    page.log("ordinary console error");

    expect(page.initScripts).toBe(1);
    expect(() => guard.assertClean()).not.toThrow();
  });

  it("fails on a reported browser violation, naming rule, route, and measurement", async ({
    expect,
  }) => {
    const guard = new RuntimeViolationGuard();
    const page = new FakePage();
    await guard.install(page);
    page.log(
      `${RuntimeViolationGuard.MARK}${JSON.stringify({
        rule: "ui.repeated-action",
        route: "/projects/:slug/quests",
        method: "GET",
        measured: 7,
        limit: 6,
        unit: "calls",
      })}`,
    );
    page.log(
      `${RuntimeViolationGuard.MARK}${JSON.stringify({
        rule: "ui.layout-shift",
        route: "/projects/:slug/quests",
        measured: 0.42,
        limit: 0.25,
        unit: "score",
      })}`,
    );

    expect(guard.violations).toHaveLength(2);
    expect(() => guard.assertClean()).toThrow(
      "Runtime rule violation on http://localhost/projects/acme/quests: ui.repeated-action on GET /projects/:slug/quests (7 calls over 6), and 1 more",
    );
  });

  it("respects ignored rules", async ({ expect }) => {
    const guard = new RuntimeViolationGuard({ ignore: ["ui.layout-shift"] });
    const page = new FakePage();
    await guard.install(page);
    page.log(
      `${RuntimeViolationGuard.MARK}${JSON.stringify({
        rule: "ui.layout-shift",
        route: "/",
        measured: 0.5,
        limit: 0.25,
        unit: "score",
      })}`,
    );

    expect(guard.violations).toHaveLength(0);
    expect(() => guard.assertClean()).not.toThrow();
  });
});
