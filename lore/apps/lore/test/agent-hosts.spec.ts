import { AgentHostController } from "@lore/core/api";
import {
  hostJobs,
  machineCommands,
  machineInventories,
  projects,
} from "@lore/core/schemas";
import { createTestMachine, setTestRunners } from "@lore/core/testing/machines";
import { LorePromptsApi } from "@lore/prompts/api";
import { LoreShipApi } from "@lore/ship/api";
import { DeployTestEntities } from "@lore/ship/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";

class Repos {
  jobs = $repository(hostJobs);
  commands = $repository(machineCommands);
  inventories = $repository(machineInventories);
  projects = $repository(projects);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);
  alepha.with(LorePromptsApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  await registerTestMachines(alepha);
  await alepha.start();
  const user = await entities.users.create({});
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  // A machine whose inventory has no runners part yet: it runs no job.
  const machine = await createTestMachine(alepha, {
    slug: "agent-1",
    createdBy: user.id,
    runners: false,
  });
  return {
    alepha,
    repos,
    controller: alepha.inject(AgentHostController),
    machineId: machine.id,
    projectId: machine.projectId,
    owner,
  };
};

type World = Awaited<ReturnType<typeof setup>>;

const agentMachines = async (w: World) =>
  (
    await w.controller.listProjectAgentHosts.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    )
  ).items;

const statusOf = async (w: World) => {
  const [machine] = await agentMachines(w);
  return { status: machine?.status, error: machine?.error };
};

describe("Agent machines", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
  });

  it("needs runners in its inventory before a machine is an Agent machine", async ({
    expect,
  }) => {
    expect(await agentMachines(w)).toEqual([]);

    // A runners part that reports an error runs nothing either.
    await setTestRunners(w.alepha, w.machineId, {
      error: "bay-jobs: no such user",
    });
    expect(await agentMachines(w)).toEqual([]);
  });

  it("derives its status from the agent CLIs its inventory reports, with no check job (#Q4636)", async ({
    expect,
  }) => {
    // Runners, but no tools yet: checking, and nothing queued on the machine.
    await setTestRunners(w.alepha, w.machineId, { tools: undefined });
    expect(await statusOf(w)).toEqual({
      status: "checking",
      error: undefined,
    });
    expect(
      await w.repos.jobs.findMany({
        where: { machineId: { eq: w.machineId } },
      }),
    ).toEqual([]);
    expect(
      await w.repos.commands.findMany({
        where: { machineId: { eq: w.machineId } },
      }),
    ).toEqual([]);

    // An agent CLI found, answering its version command: available.
    await setTestRunners(w.alepha, w.machineId, {
      tools: [{ name: "claude", kind: "agent", found: true, version: "2.1.0" }],
    });
    expect(await statusOf(w)).toEqual({
      status: "available",
      error: undefined,
    });
  });

  it("says where a job gets each tool's sign-in, asking the host only when nothing else signs it in (#Q5267)", async ({
    expect,
  }) => {
    await setTestRunners(w.alepha, w.machineId, {
      tools: [
        { name: "claude", kind: "agent", found: true, signedIn: false },
        { name: "antigravity", kind: "agent", found: true, signedIn: false },
        { name: "gh", kind: "tool", found: true, signedIn: false },
        { name: "git", kind: "tool", found: true },
      ],
    });
    const [machine] = await agentMachines(w);
    const signIn = Object.fromEntries(
      machine!.tools.map((tool) => [tool.name, tool.signIn]),
    );
    // No agent account in this project: Claude needs the host too.
    expect(signIn).toEqual({
      claude: "needed",
      antigravity: "needed",
      gh: "token",
      git: undefined,
    });
  });

  it("reads unavailable with the agent CLI's error, or why none answers", async ({
    expect,
  }) => {
    await setTestRunners(w.alepha, w.machineId, {
      tools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          error: "claude: command crashed",
        },
        { name: "git", kind: "vcs", found: true, version: "2.47.0" },
      ],
    });
    expect(await statusOf(w)).toEqual({
      status: "unavailable",
      error: "claude: command crashed",
    });

    // No agent CLI on the machine at all: unavailable, saying what to install.
    await setTestRunners(w.alepha, w.machineId, {
      tools: [{ name: "git", kind: "vcs", found: true }],
    });
    const status = await statusOf(w);
    expect(status.status).toBe("unavailable");
    expect(status.error).toMatch(/install Claude Code/);
  });

  it("lists the project's Agent machines, and none once one stops running jobs (#Q4223)", async ({
    expect,
  }) => {
    expect(await agentMachines(w)).toEqual([]);
    await setTestRunners(w.alepha, w.machineId, {});
    expect((await agentMachines(w)).map((it) => it.id)).toEqual([w.machineId]);

    // Its next inventory has no runners part: `runners:enabled` was turned off.
    await w.repos.inventories.updateMany(
      { machineId: { eq: w.machineId } },
      { data: {} },
    );
    expect(await agentMachines(w)).toEqual([]);
  });
});
