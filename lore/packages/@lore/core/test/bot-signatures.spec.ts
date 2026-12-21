import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  BotSignatures,
  LoreCoreApi,
  ProjectBotDirectory,
  type ProjectBotRef,
} from "../src/api/index.ts";
import {
  type BotSignature,
  BotSprites,
  hostJobs,
  type JobKey,
  jobKeys,
  type Project,
} from "../src/schemas/index.ts";
import {
  CoreTestEntities,
  createTestMember,
  createTestProject,
  ReadCounter,
} from "../src/testing/index.ts";

class Rows {
  keys = $repository(jobKeys);
  jobs = $repository(hostJobs);
}

/**
 * Which bot made a write (#Q5915): read from the key behind the request,
 * and answered to a reader with the job only they may open.
 */
describe("BotSignatures", () => {
  let alepha: Alepha;
  let signatures: BotSignatures;
  let rows: Rows;
  let project: Project;
  let bots: ProjectBotRef[];
  let botReads: number;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    alepha.with(ReadCounter);
    alepha.inject(CoreTestEntities);
    rows = alepha.inject(Rows);
    await alepha.start();
    signatures = alepha.inject(BotSignatures);
    project = await createTestProject(alepha, { title: "Acme" });
    bots = [];
    botReads = 0;
    alepha.inject(ProjectBotDirectory).register({
      byIds: async (ids) => {
        botReads += 1;
        return bots.filter((bot) => ids.includes(bot.id));
      },
      live: async () => bots,
    });
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const owner = (): UserAccountToken =>
    ({ id: project.createdBy, roles: ["user"] }) as UserAccountToken;

  const key = async (overrides: Partial<JobKey>) => {
    const apiKeyId = crypto.randomUUID();
    const row = await rows.keys.create({
      apiKeyId,
      jobId: crypto.randomUUID(),
      projectId: project.id,
      userId: project.createdBy,
      expiresAt: "2099-01-01T00:00:00.000Z",
      ...overrides,
    });
    return { row, apiKeyId };
  };

  const signedBy = (credentialId?: string, body?: unknown) =>
    alepha.context.run(() => signatures.current(), {
      "alepha.http.request": {
        body,
        user: {
          ...owner(),
          ...(credentialId
            ? { credential: { type: "api-key", id: credentialId } }
            : {}),
        },
      },
    });

  const job = async (
    overrides: { projectId?: number; lane?: "chat"; startedBy?: string } = {},
  ) =>
    rows.jobs.create({
      projectId: overrides.projectId ?? project.id,
      kind: "agent",
      status: "running",
      queuedAt: "2026-12-21T10:00:00.000Z",
      startedBy: overrides.startedBy ?? project.createdBy,
      input: {
        timeoutSeconds: 600,
        ...(overrides.lane ? { lane: overrides.lane } : {}),
      },
    });

  it("signs a built-in's job key and its run key with the handle and the job", async ({
    expect,
  }) => {
    const triager = await key({ bot: "triager" });
    expect(await signedBy(triager.apiKeyId)).toEqual({
      handle: "triager",
      jobId: triager.row.jobId,
    });
    const run = await key({ bot: "worker", kind: "run" });
    expect(await signedBy(run.apiKeyId)).toEqual({
      handle: "worker",
      jobId: run.row.jobId,
    });
  });

  it("signs a project bot's key with its id alone", async ({ expect }) => {
    const botId = crypto.randomUUID();
    const { row, apiKeyId } = await key({ chatAgentId: botId, bot: "lore" });
    expect(await signedBy(apiKeyId)).toEqual({ botId, jobId: row.jobId });
  });

  it("signs nothing for a member's session or own key, a CI job's key, or no request", async ({
    expect,
  }) => {
    expect(await signedBy()).toBeUndefined();
    expect(await signedBy(crypto.randomUUID())).toBeUndefined();
    const ci = await key({ kind: "run" });
    expect(await signedBy(ci.apiKeyId)).toBeUndefined();
    expect(await signatures.current()).toBeUndefined();
  });

  it("never reads a signature the request carries", async ({ expect }) => {
    const forged = {
      handle: "triager",
      jobId: crypto.randomUUID(),
      signature: { handle: "triager", jobId: crypto.randomUUID() },
      source: { kind: "mcp", bot: { handle: "triager" } },
    };
    expect(await signedBy(undefined, forged)).toBeUndefined();
    const worker = await key({ bot: "worker" });
    expect(await signedBy(worker.apiKeyId, forged)).toEqual({
      handle: "worker",
      jobId: worker.row.jobId,
    });
  });

  it("answers the bot as it is now: renamed, deleted, gone, or a handle nothing registers", async ({
    expect,
  }) => {
    const [renamed, deleted, gone] = [1, 2, 3].map(() => crypto.randomUUID());
    bots = [
      {
        id: renamed,
        projectId: project.id,
        handle: "friday",
        name: "Friday",
        sprite: "inky",
      },
      {
        id: deleted,
        projectId: project.id,
        name: "Jarvis",
        sprite: "hoot",
      },
    ];
    const jobId = crypto.randomUUID();
    const signed: BotSignature[] = [
      { handle: "runner", jobId },
      { botId: renamed, jobId },
      { botId: deleted, jobId },
      { botId: gone, jobId },
      { handle: "retired", jobId },
    ];
    const lookup = await signatures.resolve(project.id, owner(), signed);
    expect(signed.map((it) => lookup(it))).toEqual([
      { handle: "runner", name: "Runner", sprite: "runner" },
      { handle: "friday", name: "Friday", sprite: "inky" },
      { name: "Jarvis", sprite: "hoot" },
      { name: "Bot", sprite: BotSprites.fromSeed(gone) },
      {
        handle: "retired",
        name: "retired",
        sprite: BotSprites.fromSeed("retired"),
      },
    ]);
    expect(lookup(undefined)).toBeUndefined();
  });

  it("does not name another project's bot", async ({ expect }) => {
    const botId = crypto.randomUUID();
    bots = [
      {
        id: botId,
        projectId: project.id + 1,
        handle: "secret-plan",
        name: "Secret plan",
        sprite: "inky",
      },
    ];
    expect(await signatures.resolveOne(project.id, owner(), { botId })).toEqual(
      { name: "Bot", sprite: BotSprites.fromSeed(botId) },
    );
  });

  it("reads as much for forty rows as for two", async ({ expect }) => {
    const reads = alepha.inject(ReadCounter);
    const measure = async (count: number) => {
      const page: BotSignature[] = [];
      for (let i = 0; i < count; i++) {
        const { id } = await job();
        const botId = crypto.randomUUID();
        bots.push({
          id: botId,
          projectId: project.id,
          handle: `b${i}`,
          name: `B${i}`,
          sprite: "goo",
        });
        page.push({ botId, jobId: id }, { handle: "runner", jobId: id });
      }
      reads.reset();
      botReads = 0;
      const lookup = await signatures.resolve(project.id, owner(), page);
      expect(page.every((it) => lookup(it)?.jobId === it.jobId)).toBe(true);
      return {
        bots: botReads,
        jobs: reads.of("host_jobs"),
        members: reads.of("organization_members"),
      };
    };
    const few = await measure(1);
    expect(few).toMatchObject({ bots: 1, jobs: 1 });
    expect(await measure(20)).toEqual(few);
  });

  it("answers the job only to a reader who may open it", async ({ expect }) => {
    const shared = await job();
    const signature = { handle: "runner", jobId: shared.id };
    const seenBy = async (reader?: UserAccountToken, it = signature) =>
      signatures.resolveOne(project.id, reader, it);

    expect((await seenBy(owner()))?.jobId).toBe(shared.id);

    // No member of the project, and nobody at all: a feedback reporter.
    const stranger = await alepha.inject(CoreTestEntities).users.create({});
    const outside = await seenBy({ id: stranger.id } as UserAccountToken);
    expect(outside).toEqual({
      handle: "runner",
      name: "Runner",
      sprite: "runner",
    });
    expect(await seenBy(undefined)).toEqual(outside);

    // A member whose rank holds no `machine:read`.
    const { organizationRanks } = alepha.inject(CoreTestEntities);
    await organizationRanks.create({
      organizationId: project.organizationId!,
      key: "guest",
      name: "Guest",
      permissions: ["project:read"],
    });
    const guest = await alepha.inject(CoreTestEntities).users.create({});
    await createTestMember(alepha, project, guest.id, { rank: "guest" });
    expect(
      (await seenBy({ id: guest.id, roles: ["user"] } as UserAccountToken))
        ?.jobId,
    ).toBeUndefined();
  });

  it("keeps a private chat session, another project's job and a deleted job from everyone else", async ({
    expect,
  }) => {
    const { id: member } = await alepha
      .inject(CoreTestEntities)
      .users.create({});
    await createTestMember(alepha, project, member, { rank: "owner" });
    const chat = await job({ lane: "chat", startedBy: project.createdBy });
    const signature = { handle: "lore", jobId: chat.id };
    // With no guard registered a chat job is its starter's alone.
    expect(
      (await signatures.resolveOne(project.id, owner(), signature))?.jobId,
    ).toBe(chat.id);
    expect(
      await signatures.resolveOne(
        project.id,
        { id: member, roles: ["user"] } as UserAccountToken,
        signature,
      ),
    ).toEqual({ handle: "lore", name: "Lore", sprite: "lore" });

    const other = await createTestProject(alepha, {
      createdBy: project.createdBy,
    });
    const elsewhere = await job({ projectId: other.id });
    for (const jobId of [elsewhere.id, crypto.randomUUID()]) {
      const bot = await signatures.resolveOne(project.id, owner(), {
        handle: "runner",
        jobId,
      });
      expect(bot?.jobId).toBeUndefined();
    }
  });

  it("tells bots apart whatever their job", ({ expect }) => {
    const a = { handle: "worker", jobId: crypto.randomUUID() };
    const b = { handle: "worker", jobId: crypto.randomUUID() };
    expect(BotSignatures.same(a, b)).toBe(true);
    expect(BotSignatures.same(a, { ...b, handle: "triager" })).toBe(false);
    expect(BotSignatures.same(a, undefined)).toBe(false);
    expect(BotSignatures.same(undefined, null)).toBe(true);
  });
});
