import { HostController, ProjectHostController } from "@lore/core/api";
import { createTestHost } from "@lore/core/testing/hosts";
import { AgentHostService, PromptRunService } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A prompt pinned to a host its project lost lets go of it (#Q4652): before,
 * the pin outlived the loan and every run, a trigger's included, failed with
 * `No Agent host "<slug>" in this project`.
 */
describe("a prompt pinned to a host the project lost", () => {
  let w: AutomationWorld;
  let lentId: string;

  beforeEach(async () => {
    w = await automationWorld();
    // An Agent host homed elsewhere, lent to the world's project.
    const lent = await createTestHost(w.alepha, w.owner, { slug: "lent-1" });
    lentId = lent.id;
    await w.repos.hosts.updateById(lent.id, {
      jobsAllowed: true,
      jobsTools: [{ name: "claude", kind: "agent", found: true, version: "2" }],
    });
    await w.alepha
      .inject(AgentHostService)
      .setAgentHost(
        await w.repos.hosts.getOne({ where: { id: { eq: lent.id } } }),
        true,
      );
    await w.alepha
      .inject(ProjectHostController)
      .attachHost(
        { params: { projectId: w.projectId }, body: { hostId: lent.id } },
        { user: w.owner },
      );
    await w.entities.projects.updateById(w.projectId, {
      defaultHostId: w.hostId,
    });
    await w.repos.prompts.create({
      projectId: w.projectId,
      name: "weekly-status",
      builtin: true,
      host: "lent-1",
    } as never);
    // Pinned by id, which a run resolves as well.
    await w.repos.prompts.create({
      projectId: w.projectId,
      name: "dependency-check",
      builtin: true,
      host: lentId,
    } as never);
    // Pinned to the project's own host: not the lost one, kept.
    await w.repos.prompts.create({
      projectId: w.projectId,
      name: "security-check",
      builtin: true,
      host: "agent-1",
    } as never);
  });
  afterEach(async () => {
    await w.stop();
  });

  const pinOf = async (name: string) =>
    (
      await w.repos.prompts.getOne({
        where: { projectId: { eq: w.projectId }, name: { eq: name } },
      })
    ).host;
  const scheduled = () =>
    w.alepha
      .inject(PromptRunService)
      .run(w.projectId, w.owner, "weekly-status", {}, { kind: "schedule" });
  const hostOf = async (jobId: string | undefined) =>
    (await w.repos.jobs.getOne({ where: { id: { eq: jobId as string } } }))
      .hostId;

  it("keeps a slug pin while another host of the project answers to it", async ({
    expect,
  }) => {
    // A host of the project's own with the lent one's slug.
    await createTestHost(
      w.alepha,
      w.owner,
      { slug: "lent-1" },
      { projectId: w.projectId },
    );
    await w.alepha
      .inject(ProjectHostController)
      .detachHost(
        { params: { projectId: w.projectId, hostId: lentId } },
        { user: w.owner },
      );
    expect(await pinOf("weekly-status")).toBe("lent-1");
    expect(await pinOf("dependency-check")).toBeUndefined();
  });

  it("unpins it when the loan ends, says so on the detach row, and its next triggered run starts on the default Agent host", async ({
    expect,
  }) => {
    // Pinned, it runs on the lent host.
    const first = await scheduled();
    expect(await hostOf(first.jobId)).toBe(lentId);
    await w.finish(first.jobId);

    await w.alepha
      .inject(ProjectHostController)
      .detachHost(
        { params: { projectId: w.projectId, hostId: lentId } },
        { user: w.owner },
      );

    expect(await pinOf("weekly-status")).toBeUndefined();
    expect(await pinOf("dependency-check")).toBeUndefined();
    expect(await pinOf("security-check")).toBe("agent-1");
    const [row] = await w.repos.audits.findMany({
      where: {
        type: { eq: "host" },
        action: { eq: "detach" },
        scopeId: { eq: String(w.projectId) },
      },
    });
    expect(row?.metadata).toEqual({
      unpinned: ["dependency-check", "weekly-status"],
    });

    // Before, this threw `No Agent host "lent-1" in this project`.
    expect(await hostOf((await scheduled()).jobId)).toBe(w.hostId);
  });

  it("unpins it when the host is deleted, on a delete row in the project's activity", async ({
    expect,
  }) => {
    await w.alepha
      .inject(HostController)
      .deleteHost({ params: { hostId: lentId } }, { user: w.owner });

    expect(await pinOf("weekly-status")).toBeUndefined();
    const [row] = await w.repos.audits.findMany({
      where: {
        type: { eq: "host" },
        action: { eq: "delete" },
        scopeId: { eq: String(w.projectId) },
      },
    });
    expect(row?.metadata).toEqual({
      unpinned: ["dependency-check", "weekly-status"],
    });
    expect(await pinOf("security-check")).toBe("agent-1");
    expect(await hostOf((await scheduled()).jobId)).toBe(w.hostId);
  });
});
