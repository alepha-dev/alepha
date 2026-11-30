import { HostCommandTransport, HostService } from "@lore/core/api";
import { projects, hostJobs, type Host, hosts } from "@lore/core/schemas";
import { createTestHost } from "@lore/core/testing/hosts";
import { AgentHostService, LorePromptsApi } from "@lore/prompts/api";
import { LoreShipApi } from "@lore/ship/api";
import { DeployTestEntities } from "@lore/ship/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { beforeEach, describe, it } from "vitest";

class ConnectedTransport extends HostCommandTransport {
  override async push(_host: Host, _frame: unknown): Promise<boolean> {
    return true;
  }
}

class Repos {
  hosts = $repository(hosts);
  jobs = $repository(hostJobs);
  projects = $repository(projects);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });
  alepha.with({ provide: HostCommandTransport, use: ConnectedTransport });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);
  alepha.with(LorePromptsApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  await alepha.start();
  const user = await entities.users.create({});
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  const minted = await createTestHost(alepha, owner, { slug: "agent-1" });
  return {
    alepha,
    repos,
    agents: alepha.inject(AgentHostService),
    hostService: alepha.inject(HostService),
    hostId: minted.id,
    projectId: minted.projectId,
  };
};

type World = Awaited<ReturnType<typeof setup>>;

const host = (w: World) =>
  w.repos.hosts.getOne({ where: { id: { eq: w.hostId } } });

describe("Agent hosts", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });

  it("needs jobs allowed before a host becomes an Agent host", async ({
    expect,
  }) => {
    await expect(w.agents.setAgentHost(await host(w), true)).rejects.toThrow(
      "allow jobs on it first",
    );
  });

  it("derives its status from the agent CLIs its inventory reports, with no check job (#Q4636)", async ({
    expect,
  }) => {
    const status = async () => {
      const resource = w.hostService.toResource(await host(w));
      return { status: resource.agentStatus, error: resource.agentError };
    };
    // Not an Agent host: no agent status at all.
    expect(await status()).toEqual({ status: undefined, error: undefined });

    await w.repos.hosts.updateById(w.hostId, { jobsAllowed: true });
    await w.agents.setAgentHost(await host(w), true);
    // No inventory yet: checking, and nothing queued on the host.
    expect(await status()).toEqual({ status: "checking", error: undefined });
    expect(
      await w.repos.jobs.findMany({ where: { hostId: { eq: w.hostId } } }),
    ).toEqual([]);

    // An agent CLI found, answering its version command: available.
    await w.repos.hosts.updateById(w.hostId, {
      jobsTools: [
        { name: "claude", kind: "agent", found: true, version: "2.1.0" },
      ],
    });
    expect(await status()).toEqual({ status: "available", error: undefined });
  });

  it("reads unavailable with the agent CLI's error, or why none answers", async ({
    expect,
  }) => {
    await w.repos.hosts.updateById(w.hostId, {
      jobsAllowed: true,
      agentHost: true,
      jobsTools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          error: "claude: command crashed",
        },
        { name: "git", kind: "vcs", found: true, version: "2.47.0" },
      ],
    });
    let resource = w.hostService.toResource(await host(w));
    expect(resource.agentStatus).toBe("unavailable");
    expect(resource.agentError).toBe("claude: command crashed");

    // No agent CLI on the host at all: unavailable, saying what to install.
    await w.repos.hosts.updateById(w.hostId, {
      jobsTools: [{ name: "git", kind: "vcs", found: true }],
    });
    resource = w.hostService.toResource(await host(w));
    expect(resource.agentStatus).toBe("unavailable");
    expect(resource.agentError).toMatch(/install Claude Code/);
  });

  it("lists the project's Agent hosts, and none once the host stops being one (#Q4223)", async ({
    expect,
  }) => {
    expect(await w.agents.list(w.projectId)).toEqual([]);
    await w.repos.hosts.updateById(w.hostId, { jobsAllowed: true });
    await w.agents.setAgentHost(await host(w), true);
    expect((await w.agents.list(w.projectId)).map((it) => it.id)).toEqual([
      w.hostId,
    ]);
    await w.agents.setAgentHost(await host(w), false);
    expect(await w.agents.list(w.projectId)).toEqual([]);
  });
});
