import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostCommandTransport, JobKeyService } from "@lore/core/api";
import { hostJobs, hosts, type JobKey } from "@lore/core/schemas";
import { createTestHost } from "@lore/core/testing/hosts";
import { EpicAgentService } from "@lore/plan/api";
import { epics, quests } from "@lore/plan/schemas";
import { AgentHostService, PromptRunService } from "@lore/prompts/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

/**
 * Review with an agent (#Q4214): an epic's Review prompt run as an agent job,
 * its key pinned to the epic, refused for a started epic, a second run, or
 * an unconfirmed untrusted quest on a process host.
 */
class ConnectedTransport extends HostCommandTransport {
  override async push(): Promise<boolean> {
    return true;
  }
}

class Repos {
  jobs = $repository(hostJobs);
  hosts = $repository(hosts);
  epics = $repository(epics);
  quests = $repository(quests);
}

const setup = async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lore-epic-agent-"));
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:", DATA_DIR: dataDir },
  });
  alepha.with({ provide: HostCommandTransport, use: ConnectedTransport });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  bootLore(alepha);
  const entities = alepha.inject(TestEntityRepositories);
  const repos = alepha.inject(Repos);
  await alepha.start();
  const user = await entities.users.create({});
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  const host = await createTestHost(alepha, owner, { slug: "agent-1" });
  const agents = alepha.inject(AgentHostService);
  await repos.hosts.updateById(host.id, {
    jobsAllowed: true,
  });
  await agents.setAgentHost(
    await repos.hosts.getOne({ where: { id: { eq: host.id } } }),
    true,
  );
  const epic = await repos.epics.create({
    projectId: host.projectId,
    number: 3,
    title: "Search",
    status: "ready",
  });
  const other = await repos.epics.create({
    projectId: host.projectId,
    number: 4,
    title: "Other",
    status: "draft",
  });
  const quest = (shortId: number, epicId: number, extra = {}) =>
    repos.quests.create({
      projectId: host.projectId,
      shortId,
      title: `Quest ${shortId}`,
      description: "Do the work.",
      area: "web",
      priority: "medium",
      createdBy: owner.id,
      epicId,
      ...extra,
      // The row's defaults (history, objectives) are the repository's.
    } as never);
  await quest(10, epic.id);
  await quest(11, epic.id);
  await quest(20, other.id);
  return {
    alepha,
    dataDir,
    repos,
    quest,
    epic,
    service: alepha.inject(EpicAgentService),
    keys: alepha.inject(JobKeyService),
    projectId: host.projectId,
    hostId: host.id,
    owner,
  };
};

type World = Awaited<ReturnType<typeof setup>>;

/**
 * The epic's review, run as the `review-epic` prompt (#Q4275).
 */
const review = (w: World) =>
  w.alepha
    .inject(PromptRunService)
    .run(w.projectId, w.owner, "review-epic", { args: { epic: "3" } });

describe("an epic reviewed by an agent job", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
    await rm(w.dataDir, { recursive: true, force: true });
  });

  it("runs the Review prompt under the job's rules, its key pinned to the epic", async ({
    expect,
  }) => {
    const out = await review(w);
    const job = await w.repos.jobs.getOne({ where: { id: { eq: out.jobId } } });
    expect(job.prompt).toBe("review-epic");
    expect(job.input.key).toEqual({ epicId: 3 });
    expect(job.input.prompt).toContain("Nobody reads this run's chat");
    expect(job.input.prompt).toContain('Review the plan of epic #E3 "Search"');
    // Every agent job's 4 h, whatever the epic's size (#Q4439).
    expect(job.input.timeoutSeconds).toBe(14_400);
    const row = await w.repos.epics.getOne({
      where: { id: { eq: w.epic.id } },
    });
    expect(row.agentReviewJobId).toBe(out.jobId);
  });

  it("refuses a started epic, and a second run while one is queued", async ({
    expect,
  }) => {
    await review(w);
    await expect(review(w)).rejects.toThrow(/already (queued|running)/);
    await w.repos.epics.updateById(w.epic.id, { status: "in_progress" });
    await expect(review(w)).rejects.toThrow(
      "The arg 'epic' accepts a epic draft",
    );
  });

  it("refuses an epic holding an unconfirmed untrusted quest on any host, and runs once it is confirmed", async ({
    expect,
  }) => {
    const quest = await w.quest(12, w.epic.id, { untrusted: true });
    await expect(review(w)).rejects.toThrow(
      /#Q12.*a member confirms their text first/,
    );
    await w.repos.quests.updateById(quest.id, {
      untrustedConfirmedAt: new Date().toISOString(),
      untrustedConfirmedBy: w.owner.id,
    });
    const out = await review(w);
    expect(out.jobId).toBeDefined();
  });

  it("holds the key's quest tools to the epic's own quests", async ({
    expect,
  }) => {
    const key = {
      projectId: w.projectId,
      epicNumber: 3,
    } as JobKey;
    await expect(
      w.keys.checkEpicQuest(key, "quest_update", { shortId: 10 }),
    ).resolves.toBeUndefined();
    await expect(
      w.keys.checkEpicQuest(key, "quest_get", { shortId: 20 }),
    ).rejects.toThrow("the quests of epic 3 only");
    // A quest the review just filed under the epic passes.
    await w.quest(13, w.epic.id);
    await expect(
      w.keys.checkEpicQuest(key, "quest_objective_set", { shortId: 13 }),
    ).resolves.toBeUndefined();
    await expect(w.keys.checkEpicQuest(key, "quest_get", {})).rejects.toThrow(
      "the quests of epic 3 only",
    );
  });

  it("lets an epic key file a loose quest it does not take, and nothing else outside its epic (#Q4689, #Q4809)", async ({
    expect,
  }) => {
    const key = { projectId: w.projectId, epicNumber: 3 } as JobKey;
    const check = (name: string, args: Record<string, unknown>) => () =>
      w.keys.check(key, name, args);
    // Under the epic, as before.
    expect(check("quest_create", { epic_number: 3 })).not.toThrow();
    // A loose quest the run will not take: to do since #Q4809, a draft
    // still allowed.
    expect(check("quest_create", {})).not.toThrow();
    expect(check("quest_create", { tags: ["needs-human"] })).not.toThrow();
    expect(check("quest_create", { epic_number: null })).not.toThrow();
    expect(check("quest_create", { draft: true })).not.toThrow();
    // Not one under another epic, not one accepted in the same call, not a
    // loose folio.
    expect(check("quest_create", { accept: true })).toThrow(
      "files under epic 3 only",
    );
    expect(check("quest_create", { draft: true, epic_number: 4 })).toThrow(
      "files under epic 3 only",
    );
    expect(check("quest_create", { draft: true, accept: true })).toThrow(
      "files under epic 3 only",
    );
    expect(check("folio_create", { draft: true })).toThrow(
      "files under epic 3 only",
    );
    // A quest of the epic still stays in it.
    expect(check("quest_update", { shortId: 10, epic_number: 0 })).toThrow(
      "keeps quests in epic 3",
    );
  });
});
