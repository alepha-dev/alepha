import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { ProjectAgentAccountController } from "../src/api/controllers/ProjectAgentAccountController.ts";
import { agentAccounts } from "../src/api/entities/agentAccounts.ts";
import { projectEvents } from "../src/api/entities/projectEvents.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { AgentAccountService } from "../src/api/services/AgentAccountService.ts";
import {
  CoreTestEntities,
  createTestMember,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  accounts = $repository(agentAccounts);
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
    expect(await alepha.inject(AgentAccountService).credentialOf(row)).toEqual({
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
});
