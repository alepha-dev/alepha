import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { ServerProvider, serverRulesOptions } from "alepha/server";
import { describe, it } from "vitest";

import { AlephaReactRouter } from "../index.ts";
import { $page } from "../primitives/$page.ts";

// #Q5307: `request.slow-page` times a page until its loaders resolved and its
// shell is ready, and a page is never judged as a slow action.

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

class App {
  slow = $page({
    name: "slow",
    path: "/slow",
    loader: async () => {
      await sleep(40);
      return { greeting: "hello" };
    },
    component: () => "slow page",
  });

  report = $page({
    name: "report",
    path: "/report",
    rules: {
      "request.slow-page": {
        limit: 10_000,
        reason: "spec: renders a whole year",
      },
    },
    loader: async () => {
      await sleep(40);
      return {};
    },
    component: () => "report",
  });
}

const boot = async () => {
  const alepha = Alepha.create({
    env: { SERVER_PORT: 0, APP_SECRET: "test-secret" },
  }).with(AlephaReactRouter);
  alepha.inject(App);
  const violations = alepha.inject(RuntimeViolationRecorder);
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  alepha.store.mut(serverRulesOptions, (current) => ({
    ...current,
    "request.slow-action": { ...current["request.slow-action"], limit: 1 },
    "request.slow-page": { ...current["request.slow-page"], limit: 20 },
  }));
  await alepha.start();
  return {
    alepha,
    violations,
    hostname: alepha.inject(ServerProvider).hostname,
  };
};

describe("$page runtime rules", () => {
  it("judges a slow loader as a slow page, never as a slow action", async ({
    expect,
  }) => {
    const { alepha, hostname, violations } = await boot();
    const html = await (await fetch(`${hostname}/slow`)).text();
    expect(html).toContain("slow page");
    await expect.poll(() => violations.of("request.slow-page").length).toBe(1);
    const violation = violations.expectOne("request.slow-page");
    expect(violation).toMatchObject({
      route: "/slow",
      limit: 20,
      unit: "ms",
    });
    expect(violation.measured).toBeGreaterThanOrEqual(30);
    violations.expectNone("request.slow-action");
    await alepha.stop();
  });

  it("honours the page's override", async ({ expect }) => {
    const { alepha, hostname, violations } = await boot();
    expect(await (await fetch(`${hostname}/report`)).text()).toContain(
      "report",
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    violations.expectNone("request.slow-page");
    await alepha.stop();
  });
});
