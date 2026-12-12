import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { ProjectAgentAccountController } from "../src/api/controllers/ProjectAgentAccountController.ts";
import { accounts } from "../src/api/entities/accounts.ts";
import { projectEvents } from "../src/api/entities/projectEvents.ts";
import { projects } from "../src/api/entities/projects.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { AgentAccountService } from "../src/api/services/AgentAccountService.ts";
import {
  CoreTestEntities,
  createTestMember,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  accounts = $repository(accounts);
  projects = $repository(projects);
  events = $repository(projectEvents);
}

const TOKEN = "sk-ant-oat01-SECRET-0123456789abcdefWXYZ";

/**
 * Agent accounts (#Q4635): created with a write-only secret, sealed, listed
 * own and lent, renamed, lent, revoked and deleted, and never answered back:
 * no response, stored event or plain column holds the secret.
 */
describe("agent accounts", () => {
  let alepha: Alepha;
  let rows: Rows;
  let api: ProjectAgentAccountController;
  // Everything a route answered, to search for the secret at the end.
  let answered: unknown[];

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-unique-secret-for-the-agent-accounts-spec",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    alepha.inject(CoreTestEntities);
    rows = alepha.inject(Rows);
    await alepha.start();
    api = alepha.inject(ProjectAgentAccountController);
    answered = [];
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const seen = <T>(value: T): T => {
    answered.push(value);
    return value;
  };

  const owner = async () => {
    const user = await CoreTestEntities.of(alepha).users.create({});
    return { id: user.id, roles: ["user"] } as UserAccountToken;
  };

  it("creates, lists, lends, renames, revokes and deletes, never answering the secret", async ({
    expect,
  }) => {
    const me = await owner();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const borrower = await createTestProject(alepha, { createdBy: me.id });

    const created = seen(
      await api.createAgentAccount(
        {
          params: { projectId: home.id },
          body: { name: "Team Max", kind: "subscription", secret: TOKEN },
        },
        { user: me },
      ),
    );
    expect(created).toMatchObject({
      name: "Team Max",
      agent: "claude",
      kind: "subscription",
      hint: "WXYZ",
      isHome: true,
      lentTo: [],
    });

    // Sealed at rest, and opened only through credentialOf.
    const row = await rows.accounts.getById(created.id);
    expect(row.secret).not.toContain(TOKEN);
    const service = alepha.inject(AgentAccountService);
    expect(await service.credentialOf(await service.get(row.id))).toEqual({
      env: "CLAUDE_CODE_OAUTH_TOKEN",
      value: TOKEN,
    });

    // A name is unique in its home.
    await expect(
      api.createAgentAccount(
        {
          params: { projectId: home.id },
          body: { name: "Team Max", kind: "api_key", secret: TOKEN },
        },
        { user: me },
      ),
    ).rejects.toThrow(/already named/);

    const lent = seen(
      await api.lendAgentAccount(
        {
          params: { projectId: home.id, account: "Team Max" },
          body: { projectId: borrower.id },
        },
        { user: me },
      ),
    );
    expect(lent.lentTo?.map((project) => project.id)).toEqual([borrower.id]);

    const borrowed = seen(
      await api.listAgentAccounts(
        { params: { projectId: borrower.id } },
        { user: me },
      ),
    );
    expect(borrowed.items).toHaveLength(1);
    expect(borrowed.items[0]).toMatchObject({
      name: "Team Max",
      isHome: false,
      home: { id: home.id },
    });
    expect(borrowed.items[0]!.lentTo).toBeUndefined();

    // The borrower cannot rename, revoke or delete what it was lent.
    await expect(
      api.revokeAgentAccount(
        { params: { projectId: borrower.id, account: "Team Max" } },
        { user: me },
      ),
    ).rejects.toThrow(/home project manages it/);

    seen(
      await api.renameAgentAccount(
        {
          params: { projectId: home.id, account: created.id },
          body: { name: "Team Ultra" },
        },
        { user: me },
      ),
    );
    const revoked = seen(
      await api.revokeAgentAccount(
        { params: { projectId: home.id, account: "Team Ultra" } },
        { user: me },
      ),
    );
    expect(revoked.revokedAt).toBeDefined();
    await expect(
      api.revokeAgentAccount(
        { params: { projectId: home.id, account: "Team Ultra" } },
        { user: me },
      ),
    ).rejects.toThrow(/already revoked/);

    // The borrower ends the loan from its side.
    seen(
      await api.unlendAgentAccount(
        {
          params: {
            projectId: borrower.id,
            account: "Team Ultra",
            borrowerId: borrower.id,
          },
        },
        { user: me },
      ),
    );
    expect(
      (
        await api.listAgentAccounts(
          { params: { projectId: borrower.id } },
          { user: me },
        )
      ).items,
    ).toEqual([]);

    seen(
      await api.deleteAgentAccount(
        { params: { projectId: home.id, account: "Team Ultra" } },
        { user: me },
      ),
    );
    expect(await rows.accounts.count({})).toBe(0);

    // The three events, with the name and kind and nothing of the secret.
    const events = await rows.events.findMany({
      where: { projectId: { eq: home.id } },
    });
    expect(events.map((event) => event.name).sort()).toEqual([
      "agent_account.created",
      "agent_account.deleted",
      "agent_account.revoked",
    ]);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
    expect(JSON.stringify(events)).not.toContain("SECRET");
    expect(JSON.stringify(answered)).not.toContain("SECRET");
  });

  it("asks agent_account:read to list and agent_account:manage to change, in both projects to lend", async ({
    expect,
  }) => {
    const me = await owner();
    const member = await owner();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const other = await createTestProject(alepha);
    await createTestMember(alepha, home, member.id);

    await api.createAgentAccount(
      {
        params: { projectId: home.id },
        body: { name: "Key", kind: "api_key", secret: TOKEN },
      },
      { user: me },
    );

    // A plain member reads the list, and changes nothing.
    const listed = await api.listAgentAccounts(
      { params: { projectId: home.id } },
      { user: member },
    );
    expect(listed.items.map((item) => item.name)).toEqual(["Key"]);
    await expect(
      api.createAgentAccount(
        {
          params: { projectId: home.id },
          body: { name: "Mine", kind: "api_key", secret: TOKEN },
        },
        { user: member },
      ),
    ).rejects.toThrow();
    await expect(
      api.revokeAgentAccount(
        { params: { projectId: home.id, account: "Key" } },
        { user: member },
      ),
    ).rejects.toThrow();

    // Lending to a project the caller does not manage is refused.
    await expect(
      api.lendAgentAccount(
        {
          params: { projectId: home.id, account: "Key" },
          body: { projectId: other.id },
        },
        { user: me },
      ),
    ).rejects.toThrow();
  });

  it("moves an account to another home: same id and token, loans kept, a clash refused, the default it was reported (#Q4672)", async ({
    expect,
  }) => {
    const me = await owner();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const target = await createTestProject(alepha, { createdBy: me.id });
    const borrower = await createTestProject(alepha, { createdBy: me.id });
    const other = await createTestProject(alepha);
    const service = alepha.inject(AgentAccountService);

    const created = await api.createAgentAccount(
      {
        params: { projectId: home.id },
        body: { name: "Copilot", kind: "api_key", secret: TOKEN },
      },
      { user: me },
    );
    for (const projectId of [borrower.id, target.id]) {
      await api.lendAgentAccount(
        {
          params: { projectId: home.id, account: "Copilot" },
          body: { projectId },
        },
        { user: me },
      );
    }
    await api.setDefaultAgentAccount(
      { params: { projectId: home.id, account: "Copilot" } },
      { user: me },
    );
    await service.touch(created.id);
    const before = await rows.accounts.getById(created.id);

    // A name the target already holds is refused, never renamed.
    const clash = await api.createAgentAccount(
      {
        params: { projectId: target.id },
        body: { name: "Copilot", kind: "api_key", secret: TOKEN },
      },
      { user: me },
    );
    await expect(
      api.moveAgentAccount(
        {
          params: { projectId: home.id, account: "Copilot" },
          body: { projectId: target.id },
        },
        { user: me },
      ),
    ).rejects.toThrow(/already has an account named "Copilot"/);
    await api.deleteAgentAccount(
      { params: { projectId: target.id, account: clash.id } },
      { user: me },
    );

    // A target the caller does not manage is refused.
    await expect(
      api.moveAgentAccount(
        {
          params: { projectId: home.id, account: "Copilot" },
          body: { projectId: other.id },
        },
        { user: me },
      ),
    ).rejects.toThrow();

    const moved = await api.moveAgentAccount(
      {
        params: { projectId: home.id, account: "Copilot" },
        body: { projectId: target.id },
      },
      { user: me },
    );
    expect(moved.from.id).toBe(home.id);
    expect(moved.wasDefault).toBe(true);
    expect(moved.account).toMatchObject({
      id: created.id,
      name: "Copilot",
      isHome: true,
      home: { id: target.id },
    });
    // The loan elsewhere stays; the one to the new home is now its own.
    expect(moved.account.lentTo?.map((project) => project.id)).toEqual([
      borrower.id,
    ]);

    const after = await rows.accounts.getById(created.id);
    expect(after.projectId).toBe(target.id);
    expect(after.secret).toBe(before.secret);
    expect(after.lastUsedAt).toBe(before.lastUsedAt);
    expect(
      await service.credentialOf(await service.get(after.id)),
    ).toMatchObject({ value: TOKEN });

    // The home it left no longer has it, and runs nothing with it.
    const left = await api.listAgentAccounts(
      { params: { projectId: home.id } },
      { user: me },
    );
    expect(left.items).toEqual([]);
    expect(await service.defaultFor(home.id)).toBeUndefined();
    // The default set by hand is cleared, so a later loan back does not
    // silently make it the old home's default again.
    const leftHome = await CoreTestEntities.of(alepha).projects.getById(
      home.id,
    );
    expect(leftHome.defaultAgentAccountId ?? undefined).toBeUndefined();
    expect(
      await service.refusalFor(home.id, { id: created.id, name: "Copilot" }),
    ).toMatch(/no longer lent/);
    expect(
      await service.refusalFor(borrower.id, {
        id: created.id,
        name: "Copilot",
      }),
    ).toBeUndefined();
  });

  it("makes a host agent the default in place of an account, either one clearing the other, and an ended loan drops a borrowed default (#Q4914)", async ({
    expect,
  }) => {
    const me = await owner();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const borrower = await createTestProject(alepha, { createdBy: me.id });
    await api.createAgentAccount(
      {
        params: { projectId: home.id },
        body: { name: "Team Max", kind: "subscription", secret: TOKEN },
      },
      { user: me },
    );
    const list = async (projectId: number) =>
      api.listAgentAccounts({ params: { projectId } }, { user: me });
    expect((await list(home.id)).items[0]?.isDefault).toBe(true);
    expect((await list(home.id)).defaultAgent).toBeUndefined();

    // A host agent as the default: no account is any more.
    expect(
      await api.setDefaultHostAgent(
        { params: { projectId: home.id }, body: { agent: "antigravity" } },
        { user: me },
      ),
    ).toEqual({ defaultAgent: "antigravity" });
    let listed = await list(home.id);
    expect(listed.defaultAgent).toBe("antigravity");
    expect(listed.items[0]?.isDefault).toBe(false);
    // What runs on an account only (a chat agent) keeps the account chosen.
    expect(
      (await alepha.inject(AgentAccountService).defaultFor(home.id))?.name,
    ).toBe("Team Max");
    await expect(
      api.setDefaultHostAgent(
        { params: { projectId: home.id }, body: { agent: "nope" } },
        { user: me },
      ),
    ).rejects.toThrow(/Unknown agent "nope"/);

    // An account again: the host agent default goes.
    await api.setDefaultAgentAccount(
      { params: { projectId: home.id, account: "Team Max" } },
      { user: me },
    );
    listed = await list(home.id);
    expect(listed.defaultAgent).toBeUndefined();
    expect(listed.items[0]?.isDefault).toBe(true);

    // Lent and made the borrower's default, then the loan ends: the
    // borrower keeps no stale default id.
    await api.lendAgentAccount(
      {
        params: { projectId: home.id, account: "Team Max" },
        body: { projectId: borrower.id },
      },
      { user: me },
    );
    await api.setDefaultAgentAccount(
      { params: { projectId: borrower.id, account: "Team Max" } },
      { user: me },
    );
    const projectsRepo = rows.projects;
    expect(
      (await projectsRepo.getById(borrower.id)).defaultAgentAccountId,
    ).toBeDefined();
    await api.unlendAgentAccount(
      {
        params: {
          projectId: borrower.id,
          account: "Team Max",
          borrowerId: borrower.id,
        },
      },
      { user: me },
    );
    expect(
      (await projectsRepo.getById(borrower.id)).defaultAgentAccountId,
    ).toBeUndefined();
    // The home's own default is untouched.
    expect((await projectsRepo.getById(home.id)).defaultAgentAccountId).toBe(
      (await list(home.id)).items[0]?.id,
    );
  });
});
