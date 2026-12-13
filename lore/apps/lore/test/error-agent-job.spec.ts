import { ProjectSecurityService } from "@lore/core/api";
import { hostJobs, machines } from "@lore/core/schemas";
import {
  createTestMemberByProjectId,
  createTestProject,
} from "@lore/core/testing";
import { LorePromptsApi } from "@lore/prompts/api";
import {
  LoreShipApi,
  ProjectErrorController,
  SigilIngestService,
} from "@lore/ship/api";
import { type Sigil, sigils } from "@lore/ship/schemas";
import { DeployTestEntities } from "@lore/ship/testing";
import { Alepha } from "alepha";
import { RankService } from "alepha/api/organizations";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

class Repos {
  jobs = $repository(hostJobs);
  machines = $repository(machines);
  sigils = $repository(sigils);
}

/**
 * The instance's own app reports to project Home, and an agent job of
 * project Borrower failed on a machine of Home's (#Q4748):
 *
 * - `lin` owns both projects;
 * - `ada` reads Home's errors and is no member of Borrower.
 */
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
  await alepha.start();

  const person = async (username: string): Promise<UserAccountToken> => {
    const user = await entities.users.create({ username });
    return { id: user.id, roles: ["user"] };
  };
  const lin = await person("lin");
  const ada = await person("ada");

  const homeId = (await createTestProject(alepha, { createdBy: lin.id })).id;
  const machine = await repos.machines.create({
    projectId: homeId,
    createdBy: lin.id,
    slug: "box-1",
  });
  const borrower = await createTestProject(alepha, { createdBy: lin.id });

  const organizationId = await alepha
    .inject(ProjectSecurityService)
    .organizationIdOf(homeId);
  await alepha.inject(RankService).save(
    organizationId,
    {
      key: "triage",
      name: "Triage",
      permissions: ["project:read", "error:read", "machine:read"],
    },
    lin,
  );
  await createTestMemberByProjectId(alepha, homeId, ada.id, {
    rank: "triage",
  });

  const sigil: Sigil = await repos.sigils.create({
    projectId: homeId,
    name: "lore/production",
    tokenHash: "hash-agent-job",
    tokenPrefix: "sg_agentjob",
    kinds: ["errors"],
  });

  const failedJob = (status: "failed" | "timed_out", endedAt: string) =>
    repos.jobs.create({
      projectId: borrower.id,
      machineId: machine.id,
      kind: "agent",
      status,
      input: { prompt: "Work the quest.", timeoutSeconds: 600 },
      subjectType: "prompt",
      subjectId: "work-quest",
      prompt: "work-quest",
      cause: { kind: "hand" },
      reason: "Bay lost the run",
      queuedAt: "2026-12-06T16:00:00.000Z",
      startedAt: "2026-12-06T16:00:01.000Z",
      endedAt,
    });
  const first = await failedJob("failed", "2026-12-06T16:10:00.000Z");
  const second = await failedJob("failed", "2026-12-06T16:14:51.000Z");

  return {
    alepha,
    lin,
    ada,
    homeId,
    borrower,
    sigil,
    first,
    second,
    controller: alepha.inject(ProjectErrorController),
    ingest: alepha.inject(SigilIngestService),
  };
};

type World = Awaited<ReturnType<typeof setup>>;

/**
 * What the instance's server reports for `log.error("Agent job work-quest
 * failed", { projectId, jobId, ... })`, through `SigilServerErrors`.
 */
const jobFailure = (
  w: World,
  context: Record<string, string> | undefined,
  origin: "server" | "client" = "server",
) =>
  w.ingest.absorb(w.sigil, {
    errors: [
      {
        name: "Error",
        message: "Agent job work-quest failed",
        stack: "Agent job work-quest failed",
        sourceUrl: "log:lore.prompts.api",
        origin,
        ...(context ? { context } : {}),
      },
    ],
  } as never);

const only = async (w: World) => {
  const { items } = await w.controller.listProjectErrors.run(
    { params: { projectId: w.homeId }, query: { includeResolved: true } },
    { user: w.lin },
  );
  expect(items).toHaveLength(1);
  return items[0]!;
};

const detail = (w: World, errorId: number, user: UserAccountToken) =>
  w.controller.getProjectError.run(
    { params: { projectId: w.homeId, errorId } },
    { user },
  );

describe("an agent job's error names the job (#Q4748)", () => {
  let w: World;

  beforeEach(async () => {
    w = await setup();
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  it("keeps two failures of one prompt in one group, carrying the newest job's context", async ({
    expect,
  }) => {
    const ctx = (jobId: string) => ({
      projectId: String(w.borrower.id),
      jobId,
      prompt: "work-quest",
      status: "failed",
    });
    await jobFailure(w, ctx(w.first.id));
    await jobFailure(w, ctx(w.second.id));
    // A report naming nothing keeps the context stored.
    await jobFailure(w, undefined);

    const row = await only(w);
    expect(row.count).toBe(3);
    expect(row.context).toEqual(ctx(w.second.id));
  });

  it("links the job for a reader who may open it in its own project, and not for one who may not", async ({
    expect,
  }) => {
    await jobFailure(w, {
      projectId: String(w.borrower.id),
      jobId: w.second.id,
    });
    const row = await only(w);

    const owner = await detail(w, row.id, w.lin);
    expect(owner.job).toEqual({
      id: w.second.id,
      status: "failed",
      prompt: "work-quest",
      reason: "Bay lost the run",
      endedAt: "2026-12-06T16:14:51.000Z",
      project: {
        id: w.borrower.id,
        title: w.borrower.title,
        slug: w.borrower.slug || `project-${w.borrower.id}`,
      },
    });

    // `ada` reads Home's errors, and holds nothing in Borrower: the context
    // the app sent, and no job.
    const member = await detail(w, row.id, w.ada);
    expect(member.error.context?.jobId).toBe(w.second.id);
    expect(member.job).toBeUndefined();
  });

  it("names no job when the context claims another project than the job's, or no job at all", async ({
    expect,
  }) => {
    await jobFailure(w, { projectId: String(w.homeId), jobId: w.second.id });
    const row = await only(w);
    expect((await detail(w, row.id, w.lin)).job).toBeUndefined();
  });

  it("scrubs the context again at the sink, and keeps none from a browser", async () => {
    await jobFailure(w, { jobId: w.first.id }, "client");
    expect((await only(w)).context).toBeUndefined();

    await jobFailure(w, {
      jobId: w.first.id,
      reason: "ECONNRESET",
      apiToken: "abc",
      queryId: "a?b=c",
    });
    // The same group: the server's report fills it, scrubbed.
    expect((await only(w)).context).toEqual({ jobId: w.first.id });
  });
});
