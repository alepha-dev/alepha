import {
  AdminHostController,
  HostController,
  ProjectHostController,
} from "@lore/core/api";
import { createTestHost } from "@lore/core/testing/hosts";
import { AgentHostService, PromptRunService } from "@lore/prompts/api";
import { DeployHostUsage } from "@lore/ship/api";
import { ConflictError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A host's slug can be renamed (#Q4677), by its managers as by the admin
 * (#Q4656), and what pins it by slug follows: before, a prompt pinned to
 * the old slug failed every run with `No Agent host "<old>" in this
 * project`.
 */
describe("a renamed host", () => {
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
    // Pinned by id: nothing to follow.
    await w.repos.prompts.create({
      projectId: w.projectId,
      name: "dependency-check",
      builtin: true,
      host: lentId,
    } as never);
    // Pinned to another host: untouched.
    await w.repos.prompts.create({
      projectId: w.projectId,
      name: "security-check",
      builtin: true,
      host: "agent-1",
    } as never);
    // A run still waiting, pinned by the old slug.
    await w.repos.queue.create({
      projectId: w.projectId,
      prompt: "weekly-status",
      key: "",
      host: "lent-1",
      cause: { kind: "schedule" },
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

  it("is renamed by a manager with updateHost, its pins and waiting runs follow, the audit row names both slugs, and its next run starts on it", async ({
    expect,
  }) => {
    const updated = await w.alepha
      .inject(HostController)
      .updateHost(
        { params: { hostId: lentId }, body: { slug: " Lent-2 " } },
        { user: w.owner },
      );

    expect(updated.slug).toBe("lent-2");
    expect(await pinOf("weekly-status")).toBe("lent-2");
    expect(await pinOf("dependency-check")).toBe(lentId);
    expect(await pinOf("security-check")).toBe("agent-1");
    expect((await w.repos.queue.findMany({})).map((row) => row.host)).toEqual([
      "lent-2",
    ]);
    const [row] = await w.repos.audits.findMany({
      where: {
        type: { eq: "host" },
        action: { eq: "update" },
        resourceId: { eq: lentId },
      },
    });
    expect(row?.metadata).toMatchObject({
      from: { slug: "lent-1" },
      to: { slug: "lent-2" },
      repointed: { [w.projectId]: ["weekly-status"] },
    });

    // Before, this threw `No Agent host "lent-1" in this project`.
    await w.repos.queue.deleteMany({ projectId: { eq: w.projectId } });
    expect(await hostOf((await scheduled()).jobId)).toBe(lentId);
  });

  it("is renamed by the admin, and the pins follow it the same way (#Q4656)", async ({
    expect,
  }) => {
    await w.alepha
      .inject(AdminHostController)
      .adminRenameHost(
        { params: { id: lentId }, body: { slug: "lent-2" } },
        { user: { id: w.owner.id, roles: ["admin"] } },
      );

    expect(await pinOf("weekly-status")).toBe("lent-2");
    const [row] = await w.repos.audits.findMany({
      where: { type: { eq: "host" }, action: { eq: "rename" } },
    });
    expect(row?.metadata).toMatchObject({
      repointed: { [w.projectId]: ["weekly-status"] },
    });
  });

  it("keeps a slug pin while another host of the project still answers to the old slug", async ({
    expect,
  }) => {
    await createTestHost(
      w.alepha,
      w.owner,
      { slug: "lent-1" },
      { projectId: w.projectId },
    );

    await w.alepha
      .inject(HostController)
      .updateHost(
        { params: { hostId: lentId }, body: { slug: "lent-2" } },
        { user: w.owner },
      );

    expect(await pinOf("weekly-status")).toBe("lent-1");
  });

  it("moves a monitor's grace window to the new slug", async ({ expect }) => {
    // The repository Ship's usage hook writes through.
    const repo = (
      w.alepha.inject(DeployHostUsage) as unknown as {
        monitors: {
          create: (row: unknown) => Promise<{ id: string }>;
          getOne: (query: unknown) => Promise<{ graceHost?: string }>;
        };
      }
    ).monitors;
    const now = new Date().toISOString();
    const monitor = await repo.create({
      projectId: w.projectId,
      name: "Checkout API",
      kind: "http",
      target: "https://acme.example/health",
      status: "up",
      statusSince: now,
      nextCheckAt: now,
      graceHost: "lent-1",
      graceUnit: "acme.service",
    } as never);

    await w.alepha
      .inject(HostController)
      .updateHost(
        { params: { hostId: lentId }, body: { slug: "lent-2" } },
        { user: w.owner },
      );

    expect(
      (await repo.getOne({ where: { id: { eq: monitor.id } } })).graceHost,
    ).toBe("lent-2");
  });

  it("refuses a slug a project it is lent to already reaches, so no pin lands on a host nobody chose", async ({
    expect,
  }) => {
    // The world's project has its own `agent-1` and borrows `lent-1`.
    await expect(
      w.alepha
        .inject(HostController)
        .updateHost(
          { params: { hostId: lentId }, body: { slug: "agent-1" } },
          { user: w.owner },
        ),
    ).rejects.toThrow(/already reaches a host named "agent-1"/);
    expect(await pinOf("weekly-status")).toBe("lent-1");
  });

  it("refuses a slug its home project already has, and changes nothing", async ({
    expect,
  }) => {
    const lent = await w.repos.hosts.getOne({ where: { id: { eq: lentId } } });
    await createTestHost(
      w.alepha,
      w.owner,
      { slug: "taken" },
      { projectId: lent.projectId },
    );

    await expect(
      w.alepha
        .inject(HostController)
        .updateHost(
          { params: { hostId: lentId }, body: { slug: "taken", label: "x" } },
          { user: w.owner },
        ),
    ).rejects.toThrow(ConflictError);
    const after = await w.repos.hosts.getOne({ where: { id: { eq: lentId } } });
    expect(after.slug).toBe("lent-1");
    expect(after.label).toBeUndefined();
    expect(await pinOf("weekly-status")).toBe("lent-1");
  });
});
