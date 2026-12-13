import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chatAgents, ChatAgentService } from "@lore/chat/api";
import {
  AgentAccountBackfill,
  AgentAccountService,
  CredentialSealService,
  HostCommandTransport,
  HostJobService,
  ProjectAgentAccountController,
} from "@lore/core/api";
import {
  accountProjects,
  accounts,
  agentAccountProjects,
  agentAccounts,
  hostJobs,
  hosts,
  projects,
} from "@lore/core/schemas";
import { createTestHost } from "@lore/core/testing/hosts";
import { AgentHostService, AgentJobService } from "@lore/prompts/api";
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
 * The agent accounts' move into `accounts` (#Q4960, epic #E206): the
 * backfill copies `agent_accounts` verbatim (id, name, loans, the default),
 * re-sealed, once; every reader resolves the copy; and the legacy write
 * paths write `accounts` only.
 */
class ConnectedTransport extends HostCommandTransport {
  override async push(): Promise<boolean> {
    return true;
  }
}

class Repos {
  jobs = $repository(hostJobs);
  hosts = $repository(hosts);
  projects = $repository(projects);
  legacy = $repository(agentAccounts);
  legacyLoans = $repository(agentAccountProjects);
  accounts = $repository(accounts);
  links = $repository(accountProjects);
  chatAgents = $repository(chatAgents);
}

const TOKEN = "sk-ant-oat01-BACKFILL-SPEC-0123456789abcdef";
const KEY = "sk-ant-api03-BACKFILL-SPEC-0123456789abcdef";

const setup = async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lore-agent-backfill-"));
  const alepha = Alepha.create({
    env: {
      DATABASE_URL: ":memory:",
      DATA_DIR: dataDir,
      APP_SECRET: "a-strong-unique-secret-for-the-backfill-spec",
    },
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
  const borrower = await createTestHost(alepha, owner, { slug: "other" });
  return {
    alepha,
    dataDir,
    repos,
    owner,
    host,
    projectId: host.projectId,
    borrowerId: borrower.projectId,
    seal: alepha.inject(CredentialSealService),
    backfill: alepha.inject(AgentAccountBackfill),
    service: alepha.inject(AgentAccountService),
  };
};

type World = Awaited<ReturnType<typeof setup>>;

/**
 * What a project held before #E206: two accounts in `agent_accounts`, the
 * older one lent to another project, the newer one the default set by hand,
 * and a revoked one.
 */
const seedLegacy = async (w: World) => {
  const legacySeal = (secret: string) =>
    w.seal.seal(secret, AgentAccountBackfill.LEGACY_PURPOSE);
  const older = await w.repos.legacy.create({
    projectId: w.projectId,
    createdBy: w.owner.id,
    name: "Team Max",
    agent: "claude",
    kind: "subscription",
    secret: await legacySeal(TOKEN),
    secretKeyVersion: 1,
    hint: TOKEN.slice(-4),
    createdAt: "2026-11-01T10:00:00.000Z" as never,
  });
  const newer = await w.repos.legacy.create({
    projectId: w.projectId,
    createdBy: w.owner.id,
    name: "API key",
    agent: "claude",
    kind: "api_key",
    secret: await legacySeal(KEY),
    secretKeyVersion: 1,
    hint: KEY.slice(-4),
    createdAt: "2026-11-02T10:00:00.000Z" as never,
  });
  const revoked = await w.repos.legacy.create({
    projectId: w.projectId,
    name: "Gone",
    agent: "copilot",
    kind: "github_token",
    secret: await legacySeal(TOKEN),
    secretKeyVersion: 1,
    hint: "gone",
    revokedAt: "2026-11-03T10:00:00.000Z",
  });
  await w.repos.legacyLoans.create({
    accountId: older.id,
    projectId: w.borrowerId,
    createdBy: w.owner.id,
  });
  await w.repos.projects.updateById(w.projectId, {
    defaultAgentAccountId: newer.id,
  });
  return { older, newer, revoked };
};

describe("agent accounts in accounts (#Q4960)", () => {
  let w: World;
  beforeEach(async () => {
    w = await setup();
  });
  afterEach(async () => {
    await w.alepha.stop();
    await rm(w.dataDir, { recursive: true, force: true });
  });

  it("copies each active legacy account under its id and name, re-sealed, with its home, its loans and the default, and a second run writes nothing", async ({
    expect,
  }) => {
    const { older, newer, revoked } = await seedLegacy(w);

    expect(await w.backfill.run()).toEqual({ accounts: 2, links: 3 });

    const copied = await w.repos.accounts.getById(older.id);
    expect(copied).toMatchObject({
      name: "Team Max",
      projectId: w.projectId,
      provider: "claude",
      capabilities: ["agent"],
      config: { kind: "subscription" },
      hint: TOKEN.slice(-4),
      status: "active",
    });
    // Sealed again under the accounts' label: the legacy ciphertext would
    // not open there.
    expect(copied.secret).not.toBe(older.secret);
    expect(await w.service.credentialOf(await w.service.get(older.id))).toEqual(
      { env: "CLAUDE_CODE_OAUTH_TOKEN", value: TOKEN },
    );
    expect(await w.service.credentialOf(await w.service.get(newer.id))).toEqual(
      { env: "ANTHROPIC_API_KEY", value: KEY },
    );
    expect(await w.repos.accounts.findById(revoked.id)).toBeUndefined();

    // Its home row, its loan, and the default set by hand before the copy,
    // which is not the oldest.
    const links = await w.repos.links.findMany({
      where: { accountId: { inArray: [older.id, newer.id] } },
    });
    expect(
      links
        .map((it) => [it.accountId, it.projectId, it.defaultFor])
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(
      [
        [older.id, w.projectId, []],
        [older.id, w.borrowerId, []],
        [newer.id, w.projectId, ["agent"]],
      ].sort((a, b) => String(a).localeCompare(String(b))),
    );
    expect((await w.service.defaultFor(w.projectId))?.id).toBe(newer.id);
    expect((await w.service.defaultFor(w.borrowerId))?.id).toBe(older.id);

    const before = JSON.stringify([
      await w.repos.accounts.findMany({ orderBy: [{ column: "id" }] }),
      await w.repos.links.findMany({ orderBy: [{ column: "id" }] }),
    ]);
    expect(await w.backfill.run()).toEqual({ accounts: 0, links: 0 });
    expect(
      JSON.stringify([
        await w.repos.accounts.findMany({ orderBy: [{ column: "id" }] }),
        await w.repos.links.findMany({ orderBy: [{ column: "id" }] }),
      ]),
    ).toBe(before);
  });

  it("skips a row whose secret cannot be opened, leaves it open, and copies the others (#Q5110)", async ({
    expect,
  }) => {
    const { older, newer } = await seedLegacy(w);
    // Sealed under another key, as a row copied from an instance with
    // another APP_SECRET is: it never opens here.
    const foreign = await w.repos.legacy.create({
      projectId: w.projectId,
      createdBy: w.owner.id,
      name: "Copied from elsewhere",
      agent: "claude",
      kind: "api_key",
      secret: await w.seal.seal(KEY, "another:instance:v1"),
      secretKeyVersion: 1,
      hint: KEY.slice(-4),
    });

    expect(await w.backfill.run()).toEqual({ accounts: 2, links: 3 });
    expect(await w.repos.accounts.findById(foreign.id)).toBeUndefined();
    expect((await w.repos.legacy.getById(foreign.id)).revokedAt).toBeFalsy();
    expect((await w.repos.legacy.getById(older.id)).revokedAt).toBeDefined();

    // Reads that wait on the backfill answer, rather than fail.
    await w.backfill.ensure();
    expect((await w.service.defaultFor(w.projectId))?.id).toBe(newer.id);
  });

  it("never brings back an account deleted, a loan ended or a home moved since the copy, even for a row an earlier run left open", async ({
    expect,
  }) => {
    const { older, newer } = await seedLegacy(w);
    await w.backfill.run();
    // Each copied row is closed, so nothing reads it again.
    expect((await w.repos.legacy.getById(older.id)).revokedAt).toBeDefined();
    expect((await w.repos.legacy.getById(newer.id)).revokedAt).toBeDefined();

    await w.service.delete(w.projectId, newer.id, w.owner);
    await w.service.unlend(older.id, w.borrowerId, w.owner);
    expect(await w.backfill.run()).toEqual({ accounts: 0, links: 0 });
    expect(await w.repos.accounts.findById(newer.id)).toBeUndefined();

    // A row an earlier run copied and left open, as runs did before rows
    // were closed: its links are not made again, and it is closed now.
    await w.repos.legacy.updateById(older.id, { revokedAt: null as never });
    expect(await w.backfill.run()).toEqual({ accounts: 0, links: 0 });
    expect(
      (
        await w.repos.links.findMany({
          where: { accountId: { eq: older.id } },
        })
      ).map((it) => it.projectId),
    ).toEqual([w.projectId]);
    expect((await w.repos.legacy.getById(older.id)).revokedAt).toBeDefined();
  });

  it("resolves a copied account by its name in a run and in a host job's spec, and by its id in a chat agent", async ({
    expect,
  }) => {
    const { older } = await seedLegacy(w);
    // A chat agent saved with the account's id before the copy.
    const agent = await w.repos.chatAgents.create({
      projectId: w.projectId,
      handle: "jarvis",
      name: "Jarvis",
      prePrompt: "Check things.",
      agentAccountId: older.id,
    });
    // Nothing runs the backfill by hand: the first read does.
    await w.repos.hosts.updateById(w.host.id, {
      jobsAllowed: true,
      jobsAgentAccounts: true,
    });
    await w.alepha
      .inject(AgentHostService)
      .setAgentHost(
        await w.repos.hosts.getOne({ where: { id: { eq: w.host.id } } }),
        true,
      );

    const job = await w.alepha.inject(AgentJobService).start({
      projectId: w.projectId,
      prompt: "Triage feedback 4.",
      feedbackNumber: 4,
      workspace: "triage",
      startedBy: w.owner.id,
      subjectType: "feedback",
      subjectId: "4",
      agentAccount: "Team Max",
    });
    expect(job.input.agentAccount).toEqual({ id: older.id, name: "Team Max" });
    const spec = await w.alepha
      .inject(HostJobService)
      .spec(
        await w.repos.jobs.getOne({ where: { id: { eq: job.id } } }),
        "https://lore.test",
      );
    expect(spec.agentAccount).toEqual({
      env: "CLAUDE_CODE_OAUTH_TOKEN",
      value: TOKEN,
    });

    const listed = await w.alepha.inject(ChatAgentService).list(w.projectId);
    expect(listed.find((it) => it.id === agent.id)).toMatchObject({
      agentAccountId: older.id,
      agentAccountName: "Team Max",
    });
  });

  it("writes an account created through the legacy endpoint to accounts only", async ({
    expect,
  }) => {
    const created = await w.alepha
      .inject(ProjectAgentAccountController)
      .createAgentAccount(
        {
          params: { projectId: w.projectId },
          body: { name: "Fresh", kind: "github_token", secret: TOKEN },
        },
        { user: w.owner },
      );

    expect(created).toMatchObject({
      name: "Fresh",
      agent: "copilot",
      kind: "github_token",
      isHome: true,
    });
    expect(await w.repos.accounts.getById(created.id)).toMatchObject({
      provider: "copilot",
      config: { kind: "github_token" },
    });
    expect(await w.repos.legacy.count({})).toBe(0);
    expect(await w.repos.legacyLoans.count({})).toBe(0);
  });
});
