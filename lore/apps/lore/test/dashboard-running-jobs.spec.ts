import { DashboardMetricRegistry } from "@lore/core/api";
import {
  type DashboardCardValue,
  DashboardMetricCatalog,
  hostJobs,
  type Project,
} from "@lore/core/schemas";
import { createTestMachine } from "@lore/core/testing/machines";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class JobRepositories {
  jobs = $repository(hostJobs);
}

const token = (id: string): UserAccountToken => ({ id, roles: ["user"] });

/**
 * The Running jobs card (#Q4342): the agent jobs queued or running, what
 * each row says, and what gates the card (Prompts, `machine:read`).
 */
describe("dashboard running jobs card", () => {
  let alepha: Alepha;
  let repos: JobRepositories;
  let dateTime: DateTimeProvider;

  beforeEach(async () => {
    alepha = Alepha.create({ env: { DATABASE_URL: ":memory:" } });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    alepha.inject(TestEntityRepositories);
    repos = alepha.inject(JobRepositories);
    await registerTestMachines(alepha);
    await alepha.start();
    dateTime = alepha.inject(DateTimeProvider);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const resolve = async (project: Project): Promise<DashboardCardValue> =>
    (
      await alepha.inject(DashboardMetricRegistry).resolveForProject(
        [
          {
            id: 1,
            metric: "runningJobs",
            scope: { kind: "projects", projectIds: [project.id] },
            filters: {},
            size: 1,
            position: 0,
          },
        ],
        token(project.createdBy!),
        project,
      )
    )[0]!;

  const withPrompts = () =>
    createTestProject(alepha, {
      capabilities: [{ key: "plan" }, { key: "prompts" }],
    });

  it("is offered in the Add card panel, gated on Prompts and machine:read", ({
    expect,
  }) => {
    expect(
      alepha.inject(DashboardMetricCatalog).get("runningJobs"),
    ).toMatchObject({
      boards: ["project"],
      presentation: "list",
      requires: "machine:read",
      needs: { capability: "prompts" },
    });
  });

  it("lists the agent jobs in flight, running first, each linking to its job", async ({
    expect,
  }) => {
    const project = await withPrompts();
    const machine = await createTestMachine(alepha, {
      projectId: project.id,
      createdBy: project.createdBy!,
      slug: "acme-1",
    });
    const job = (status: "queued" | "running" | "succeeded", prompt: string) =>
      repos.jobs.create({
        projectId: project.id,
        machineId: machine.id,
        kind: "agent",
        status,
        input: { timeoutSeconds: 600 },
        prompt,
        queuedAt: dateTime.nowISOString(),
        ...(status === "queued" ? {} : { startedAt: dateTime.nowISOString() }),
      });
    const waiting = await job("queued", "triage");
    const running = await job("running", "work-loose-quests");
    await job("succeeded", "review-epic");

    const value = await resolve(project);

    expect(value).toMatchObject({ ok: true, value: 1 });
    expect(
      (value.rows ?? []).map((row) => [row.id, row.title, row.badge]),
    ).toEqual([
      ["acme-1", "Work on loose quests", "running"],
      ["acme-1", "Triage feedback and errors", "queued"],
    ]);
    expect(value.rows?.[0]?.at).toBe(running.startedAt);
    expect(value.rows?.[1]?.at).toBe(waiting.queuedAt);
    expect(value.rows?.[0]?.link).toEqual({
      route: "projectJob",
      params: { projectSlug: project.slug, jobId: running.id },
    });
    expect(value.link?.route).toBe("projectSettingsPromptJobs");
  });

  it("answers noJobs when nothing is queued or running", async ({ expect }) => {
    const project = await withPrompts();
    expect((await resolve(project)).empty).toBe("noJobs");
  });

  it("is not resolved for a project without Prompts", async ({ expect }) => {
    const project = await createTestProject(alepha, {
      capabilities: [{ key: "plan" }],
    });
    const value = await resolve(project);
    expect(value.rows).toBeUndefined();
    expect(value.empty).toBeDefined();
  });
});
