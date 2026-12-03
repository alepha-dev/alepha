import { CapabilityTools } from "@lore/core/mcp";
import { createPresetRanks } from "@lore/core/testing";
import { Alepha } from "alepha";
import { JobQueueProvider } from "alepha/api/jobs";
import { CronProvider } from "alepha/scheduler";
import { currentUserAtom, type UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestMember,
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";
import { ManualCronProvider } from "./fixtures/ManualCronProvider.ts";

class QuietQueue extends JobQueueProvider {
  public override async dispatch() {}
}

/**
 * `project_capability_list` and `project_capability_set` (#Q4727), on the
 * actions Settings > Capabilities and `lore project capability` call.
 */
describe("Capability tools", () => {
  let alepha: Alepha;
  let tools: CapabilityTools;
  let project: Awaited<ReturnType<typeof createTestProject>>;
  let owner: UserAccountToken;
  let member: UserAccountToken;
  const call = (user: UserAccountToken, tool: any, params: object) =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, user);
      return tool.execute({ project: project.id, ...params });
    }) as Promise<any>;
  const optionsOf = (state: any) =>
    Object.fromEntries(
      state.options.map((it: any) => [it.key, it.enabled] as const),
    );

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        DATABASE_URL: ":memory:",
        SERVER_PORT: 0,
        LOG_LEVEL: "silent",
        APP_SECRET: "a-spec-secret-that-is-not-the-default-one",
      },
    })
      .with({ provide: CronProvider, use: ManualCronProvider })
      .with({ provide: JobQueueProvider, use: QuietQueue });
    bootLore(alepha, ["api", "mcp"]);
    const rows = alepha.inject(TestEntityRepositories);
    tools = alepha.inject(CapabilityTools);
    await alepha.start();
    project = await createTestProject(alepha, {
      capabilities: [{ key: "plan", options: { epics: true, feedback: true } }],
    });
    await createPresetRanks(alepha, project.id);
    await rows.users.updateById(project.createdBy, { roles: ["user"] });
    owner = { id: project.createdBy, roles: ["user"] };
    const other = await rows.users.create({
      email: "member@example.test",
      roles: ["user"],
    });
    await createTestMember(alepha, project, other.id, { rank: "member" });
    member = { id: other.id, roles: ["user"] };
  });
  afterEach(async () => {
    await alepha.stop();
  });

  it("project_capability_list reads every capability of the registry, to any member", async ({
    expect,
  }) => {
    const { capabilities } = await call(
      member,
      tools.project_capability_list,
      {},
    );
    const keys = capabilities.map((it: any) => it.key);
    expect(keys).toEqual(expect.arrayContaining(["plan", "remember", "ship"]));
    const plan = capabilities.find((it: any) => it.key === "plan");
    expect(plan.enabled).toBe(true);
    expect(optionsOf(plan)).toMatchObject({
      epics: true,
      feedback: true,
      releases: false,
    });
    expect(capabilities.find((it: any) => it.key === "ship").enabled).toBe(
      false,
    );
  });

  it("project_capability_set sets options and keeps the ones not named", async ({
    expect,
  }) => {
    const plan = await call(owner, tools.project_capability_set, {
      key: "plan",
      options: { releases: true, feedback: false },
    });
    expect(plan.enabled).toBe(true);
    expect(optionsOf(plan)).toMatchObject({
      epics: true,
      releases: true,
      feedback: false,
    });
  });

  it("project_capability_set turns a capability on with options, and off", async ({
    expect,
  }) => {
    const on = await call(owner, tools.project_capability_set, {
      key: "ship",
      enabled: true,
      options: { uptime: true },
    });
    expect(on.enabled).toBe(true);
    // Off to on starts from what Settings preselects: `track`.
    expect(optionsOf(on)).toMatchObject({
      uptime: true,
      track: true,
      deploy: false,
    });

    const off = await call(owner, tools.project_capability_set, {
      key: "ship",
      enabled: false,
    });
    expect(off.enabled).toBe(false);
    const { capabilities } = await call(
      owner,
      tools.project_capability_list,
      {},
    );
    expect(capabilities.find((it: any) => it.key === "ship").enabled).toBe(
      false,
    );
  });

  it("project_capability_set names an unknown key or option, and refuses options on a capability left off", async ({
    expect,
  }) => {
    await expect(
      call(owner, tools.project_capability_set, {
        key: "shipp",
        enabled: true,
      }),
    ).rejects.toThrow(/No capability called "shipp".*plan/);
    await expect(
      call(owner, tools.project_capability_set, {
        key: "plan",
        options: { epicz: true },
      }),
    ).rejects.toThrow(/plan has no option "epicz".*epics/);
    await expect(
      call(owner, tools.project_capability_set, {
        key: "ship",
        options: { uptime: true },
      }),
    ).rejects.toThrow(/ship is off/);
    await expect(
      call(owner, tools.project_capability_set, { key: "plan" }),
    ).rejects.toThrow(/Nothing to set/);
    await expect(
      call(owner, tools.project_capability_set, {
        key: "plan",
        enabled: false,
        options: { epics: true },
      }),
    ).rejects.toThrow(/Turning plan off forgets its options/);
  });

  it("project_capability_set is refused to a rank without capability:manage", async ({
    expect,
  }) => {
    await expect(
      call(member, tools.project_capability_set, {
        key: "ship",
        enabled: true,
      }),
    ).rejects.toThrow(/capability:manage/);
    const { capabilities } = await call(
      owner,
      tools.project_capability_list,
      {},
    );
    expect(capabilities.find((it: any) => it.key === "ship").enabled).toBe(
      false,
    );
  });
});
