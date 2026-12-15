import { describe, it } from "vitest";

import { ProjectLoaderRegistry } from "./ProjectLoaderRegistry.ts";

const project = { id: 7, capabilities: [] };

/**
 * A project's side reads (#Q5153): the loader never awaits them, and each
 * writes only while its project is still the one open.
 */
describe("ProjectLoaderRegistry.deferred", () => {
  it("leaves the side reads out of fetch, and writes each once it settles while the project is open", async ({
    expect,
  }) => {
    const registry = new ProjectLoaderRegistry();
    const written: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    registry.register({
      key: "deploy",
      order: 30,
      load: async () => () => written.push("errors"),
      deferred: async () => {
        await slow;
        return () => written.push("instances");
      },
      leave: () => {},
    });

    // The loader's own fetch answers with the side read still pending.
    const apply = await registry.fetch(project);
    apply();
    expect(written).toEqual(["errors"]);

    const done = registry.deferred(project, () => true);
    release();
    await done;
    expect(written).toEqual(["errors", "instances"]);
  });

  it("drops the write of a project left meanwhile, and a failed side read costs its own write only", async ({
    expect,
  }) => {
    const registry = new ProjectLoaderRegistry();
    const written: string[] = [];
    registry.register({
      key: "a",
      order: 10,
      load: async () => () => {},
      deferred: async () => {
        throw new Error("transient");
      },
      leave: () => {},
    });
    registry.register({
      key: "b",
      order: 20,
      load: async () => () => {},
      deferred: async () => () => written.push("b"),
      leave: () => {},
    });

    await registry.deferred(project, () => false);
    expect(written).toEqual([]);

    await registry.deferred(project, () => true);
    expect(written).toEqual(["b"]);
  });

  it("settles once the side reads have written, so a page that shows one can wait for it", async ({
    expect,
  }) => {
    const registry = new ProjectLoaderRegistry();
    const written: string[] = [];
    registry.register({
      key: "deploy",
      order: 30,
      load: async () => () => {},
      deferred: async () => () => written.push("instances"),
      leave: () => {},
    });

    // Nothing in flight: settled at once.
    await registry.settled();
    void registry.deferred(project, () => true);
    await registry.settled();
    expect(written).toEqual(["instances"]);
  });
});
