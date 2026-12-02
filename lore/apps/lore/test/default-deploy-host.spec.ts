import { ProjectHostController } from "@lore/core/api";
import { createTestHost } from "@lore/core/testing/hosts";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A project's default deploy host (#Q4698): where a copy created with no
 * host named goes when several hosts are lent. Separate from the default
 * Agent host, set on a host lent here only, and cleared when its loan ends.
 */
describe("a project's default deploy host", () => {
  let w: AutomationWorld;
  let lentId: string;
  const controller = () => w.alepha.inject(ProjectHostController);

  beforeEach(async () => {
    w = await automationWorld();
    // A second host, homed elsewhere and lent here: two hosts lent.
    const lent = await createTestHost(w.alepha, w.owner, { slug: "copies-1" });
    lentId = lent.id;
    await controller().attachHost(
      { params: { projectId: w.projectId }, body: { hostId: lent.id } },
      { user: w.owner },
    );
  });
  afterEach(async () => {
    await w.stop();
  });

  const setDefault = (hostId: string) =>
    controller().setDefaultDeployHost(
      { params: { projectId: w.projectId, hostId } },
      { user: w.owner },
    );
  const listed = async () =>
    (
      await controller().listProjectHosts(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      )
    ).items;
  const stored = async () =>
    (await w.entities.projects.getById(w.projectId)).defaultDeployHostId ??
    undefined;

  it("is set on a lent host, flagged on its row only, and apart from the default Agent host", async ({
    expect,
  }) => {
    await w.entities.projects.updateById(w.projectId, {
      defaultHostId: w.hostId,
    });
    await setDefault(lentId);

    expect(await stored()).toBe(lentId);
    const items = await listed();
    expect(
      items.filter((item) => item.defaultDeployHost).map((item) => item.slug),
    ).toEqual(["copies-1"]);
    // The default Agent host is untouched.
    expect(items.find((item) => item.id === w.hostId)?.defaultAgentHost).toBe(
      true,
    );
    expect((await w.entities.projects.getById(w.projectId)).defaultHostId).toBe(
      w.hostId,
    );
  });

  it("refuses a host not lent to the project", async ({ expect }) => {
    const elsewhere = await createTestHost(w.alepha, w.owner, {
      slug: "elsewhere",
    });
    await expect(setDefault(elsewhere.id)).rejects.toThrow(
      "Not lent to this project",
    );
    expect(await stored()).toBeUndefined();
  });

  it("is cleared by hand, and a clear naming another host leaves it", async ({
    expect,
  }) => {
    await setDefault(lentId);
    await controller().clearDefaultDeployHost(
      { params: { projectId: w.projectId, hostId: w.hostId } },
      { user: w.owner },
    );
    expect(await stored()).toBe(lentId);

    await controller().clearDefaultDeployHost(
      { params: { projectId: w.projectId, hostId: lentId } },
      { user: w.owner },
    );
    expect(await stored()).toBeUndefined();
    expect((await listed()).some((item) => item.defaultDeployHost)).toBe(false);
  });

  it("is cleared when its loan ends, and does not come back with a new loan", async ({
    expect,
  }) => {
    await setDefault(lentId);
    await controller().detachHost(
      { params: { projectId: w.projectId, hostId: lentId } },
      { user: w.owner },
    );
    expect(await stored()).toBeUndefined();

    await controller().attachHost(
      { params: { projectId: w.projectId }, body: { hostId: lentId } },
      { user: w.owner },
    );
    expect((await listed()).some((item) => item.defaultDeployHost)).toBe(false);
  });

  it("survives the end of another host's loan", async ({ expect }) => {
    await setDefault(w.hostId);
    await controller().detachHost(
      { params: { projectId: w.projectId, hostId: lentId } },
      { user: w.owner },
    );
    expect(await stored()).toBe(w.hostId);
  });
});
