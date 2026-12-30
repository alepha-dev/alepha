import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  codeNpmPackages,
  NpmPackageService,
  NpmRegistry,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";
import { FakeNpmRegistry } from "./fixtures/FakeNpmRegistry.ts";

class PackageProbe {
  public readonly rows = $repository(codeNpmPackages);
}

describe("NpmPackageService (#Q6632)", () => {
  let ctx: CodeRepoContext;
  let npm: FakeNpmRegistry;
  let packages: NpmPackageService;
  let clock: DateTimeProvider;

  beforeEach(async () => {
    ctx = await bootCodeRepo({
      providers: [{ provide: NpmRegistry, use: FakeNpmRegistry }],
      probes: [PackageProbe],
    });
    npm = ctx.alepha.inject(NpmRegistry) as FakeNpmRegistry;
    packages = ctx.alepha.inject(NpmPackageService);
    clock = ctx.alepha.inject(DateTimeProvider);
  });

  afterEach(() => ctx.stop());

  it("asks once for a package, then only when its row is too old", async ({
    expect,
  }) => {
    npm.publish("react", ["19.0.0", "19.1.0"], { etag: '"1"' });
    const rows = await packages.refresh(["react", "react"]);
    expect(rows.get("react")).toMatchObject({
      status: "ok",
      latest: "19.1.0",
      releases: [{ version: "19.0.0" }, { version: "19.1.0" }],
    });
    await packages.refresh(["react"]);
    await packages.refresh(["react"], {
      olderThan: clock.now().subtract(1, "hour").toISOString(),
    });
    expect(npm.asked).toEqual([{ name: "react" }]);

    // Too old: asked with its etag, and unchanged only moves the date.
    const later = clock.now().add(1, "minute").toISOString();
    const again = await packages.refresh(["react"], { olderThan: later });
    expect(npm.asked).toEqual([
      { name: "react" },
      { name: "react", etag: '"1"' },
    ]);
    expect(again.get("react")!.releases).toHaveLength(2);
    expect(again.get("react")!.checkedAt >= rows.get("react")!.checkedAt).toBe(
      true,
    );
  });

  it("asks once for a package two checks need at the same time", async ({
    expect,
  }) => {
    npm.publish("react", ["19.0.0"]);
    npm.gate = () => new Promise((resolve) => setImmediate(resolve));
    const [a, b] = await Promise.all([
      packages.refresh(["react", "vite"]),
      packages.refresh(["react", "zod"]),
    ]);
    expect([a.has("react"), b.has("react")]).toEqual([true, true]);
    expect(npm.asked.map((it) => it.name).sort()).toEqual([
      "react",
      "vite",
      "zod",
    ]);
  });

  it("keeps a missing package as an answer, and clears what a package lost", async ({
    expect,
  }) => {
    npm.publish("ui", ["1.0.0"], { repository: "acme/ui", etag: '"1"' });
    await packages.refresh(["ui", "private"]);
    expect((await packages.refresh(["private"])).get("private")).toMatchObject({
      status: "missing",
      releases: [],
    });
    expect(npm.asked).toHaveLength(2);

    npm.answers.delete("ui");
    const later = clock.now().add(1, "minute").toISOString();
    const row = (await packages.refresh(["ui"], { olderThan: later })).get(
      "ui",
    )!;
    expect(row.status).toBe("missing");
    expect(row.latest).toBeUndefined();
    expect(row.repository).toBeUndefined();
    expect(row.etag).toBeUndefined();
  });

  it("keeps the row of a package npm failed on, and has none for a new one", async ({
    expect,
  }) => {
    npm.publish("react", ["19.0.0"]);
    await packages.refresh(["react"]);
    npm.answers.set("react", { kind: "failed", reason: "npm answered 500" });
    npm.answers.set("vite", { kind: "failed", reason: "timed out" });
    const later = clock.now().add(1, "minute").toISOString();
    const rows = await packages.refresh(["react", "vite"], {
      olderThan: later,
    });
    expect([...rows.keys()]).toEqual(["react"]);
    expect(rows.get("react")).toMatchObject({ latest: "19.0.0" });
  });

  it("stops asking when npm says to slow down, and keeps what it has", async ({
    expect,
  }) => {
    const names = Array.from({ length: 50 }, (_, i) => `p${i}`);
    npm.publish("p0", ["1.0.0"]);
    for (const name of names.slice(1)) {
      npm.answers.set(name, { kind: "limited", reason: "npm answered 429" });
    }
    const rows = await packages.refresh(names);
    expect([...rows.keys()]).toEqual(["p0"]);
    expect(npm.asked.length).toBeLessThanOrEqual(
      NpmPackageService.CONCURRENCY * 2,
    );

    // Nobody else asks either, until the pause is over.
    npm.asked.length = 0;
    await packages.refresh(["vite"]);
    expect(npm.asked).toEqual([]);
    await clock.travel([NpmPackageService.PAUSE_MINUTES + 1, "minutes"]);
    await packages.refresh(["vite"]);
    expect(npm.asked).toEqual([{ name: "vite" }]);
  });

  it("stops asking when npm is down, not when a few packages fail", async ({
    expect,
  }) => {
    const names = Array.from({ length: 50 }, (_, i) => `p${i}`);
    const failed = { kind: "failed", reason: "npm answered 500" } as const;
    names.forEach((name, i) => {
      if (i % 3) npm.answers.set(name, failed);
    });
    await packages.refresh(names);
    expect(npm.asked).toHaveLength(50);

    npm.asked.length = 0;
    const down = names.map((name) => `down-${name}`);
    for (const name of down) npm.answers.set(name, failed);
    await packages.refresh(down);
    expect(npm.asked.length).toBeLessThan(
      NpmPackageService.FAILURES + NpmPackageService.CONCURRENCY,
    );
    npm.asked.length = 0;
    await packages.refresh(["vite"]);
    expect(npm.asked).toEqual([]);
  });

  it("does not ask for ever when npm is slow, and keeps what it was told", async ({
    expect,
  }) => {
    const names = Array.from({ length: 50 }, (_, i) => `p${i}`);
    for (const name of names) npm.publish(name, ["1.0.0"]);
    npm.gate = async () => {
      await clock.travel([1, "minute"]);
    };
    const rows = await packages.refresh(names);
    expect(npm.asked.length).toBeLessThan(20);
    expect(rows.size).toBe(npm.asked.length);
  });

  it("asks a few at a time", async ({ expect }) => {
    let open = 0;
    let most = 0;
    npm.gate = async () => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setImmediate(resolve));
      open -= 1;
    };
    await packages.refresh(Array.from({ length: 20 }, (_, i) => `p${i}`));
    expect(npm.asked).toHaveLength(20);
    expect(most).toBe(NpmPackageService.CONCURRENCY);
  });

  it("deletes a row nobody needed for 30 days, and only that one", async ({
    expect,
  }) => {
    npm.publish("used", ["1.0.0"]);
    npm.publish("unused", ["1.0.0"]);
    await packages.refresh(["used", "unused"]);
    const { rows } = ctx.alepha.inject(PackageProbe);
    await rows.updateMany(
      { name: { inArray: ["used", "unused"] } },
      { usedAt: clock.now().subtract(31, "days").toISOString() },
    );
    // A check that needs it, even one that asks npm nothing.
    await packages.refresh(["used"]);
    expect(await packages.deleteUnused()).toBe(1);
    expect([...(await packages.find(["used", "unused"])).keys()]).toEqual([
      "used",
    ]);
  });
});
