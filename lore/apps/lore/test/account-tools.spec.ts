import {
  AgentAccountBackfill,
  AgentAccountService,
  CredentialSealService,
} from "@lore/core/api";
import { AccountTools } from "@lore/core/mcp";
import { agentAccounts } from "@lore/core/schemas";
import { createTestProject } from "@lore/core/testing";
import { AgentAccountTools } from "@lore/prompts/mcp";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

/**
 * The `account_*` tools (#Q4961): every one answers without a secret, none
 * creates or rotates, and the deprecated `agent_account_*` tools still act
 * on an agent account copied from `agent_accounts`.
 */
class Repos {
  legacy = $repository(agentAccounts);
}

const TOKEN = "sk-ant-oat01-ACCOUNT-TOOLS-SPEC-0123456789abcdef";

describe("account tools", () => {
  let alepha: Alepha;
  let project: Awaited<ReturnType<typeof createTestProject>>;
  let ownerId: string;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-unique-secret-for-the-account-tools-spec",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaMcp);
    bootLore(alepha, ["api", "mcp"]);
    alepha.inject(TestEntityRepositories);
    alepha.inject(Repos);
    await alepha.start();
    project = await createTestProject(alepha, { title: "Acme" });
    ownerId = project.createdBy!;
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const as = <R>(fn: () => Promise<R>): Promise<R> =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: ownerId, roles: ["user"] });
      alepha.store.set("alepha.http.request", {
        user: { id: ownerId, roles: ["user"] },
      } as never);
      return fn();
    });

  it("lists, reads, updates and sets defaults with no secret anywhere, and offers no create or rotate", async ({
    expect,
  }) => {
    const tools = alepha.inject(AccountTools);
    expect(Object.keys(tools)).not.toContain("account_create");
    expect(Object.keys(tools)).not.toContain("account_rotate");

    await alepha.inject(AgentAccountService).create(
      project.id,
      {
        name: "Team Max",
        agent: "claude",
        kind: "subscription",
        secret: TOKEN,
      },
      { id: ownerId, roles: ["user"] },
    );

    const answers = await as(async () => [
      await tools.account_list.execute({ project: project.id }),
      await tools.account_list.execute({
        project: project.id,
        capability: "agent",
      }),
      await tools.account_get.execute({
        project: project.id,
        name: "Team Max",
      }),
      await tools.account_update.execute({
        project: project.id,
        name: "Team Max",
        new_name: "Team Pro",
      }),
      await tools.account_default.execute({
        project: project.id,
        name: "Team Pro",
        capability: "agent",
      }),
    ]);
    const [all, agents, one, renamed, defaulted] = answers as any[];
    expect(all.accounts.map((it: any) => it.name)).toEqual(["Team Max"]);
    expect(agents.accounts).toHaveLength(1);
    expect(one).toMatchObject({
      provider: "claude",
      capabilities: ["agent"],
      hint: TOKEN.slice(-4),
    });
    expect(renamed.name).toBe("Team Pro");
    expect(defaulted.defaultFor).toEqual(["agent"]);
    expect(JSON.stringify(answers)).not.toContain(TOKEN.slice(0, -4));
  });

  it("acts on an agent account copied from agent_accounts through the deprecated agent_account_* tools", async ({
    expect,
  }) => {
    const sealed = await alepha
      .inject(CredentialSealService)
      .seal(TOKEN, AgentAccountBackfill.LEGACY_PURPOSE);
    const legacy = await alepha.inject(Repos).legacy.create({
      projectId: project.id,
      createdBy: ownerId,
      name: "Old",
      agent: "claude",
      kind: "subscription",
      secret: sealed,
      secretKeyVersion: 1,
      hint: TOKEN.slice(-4),
    });

    const legacyTools = alepha.inject(AgentAccountTools);
    const listed = (await as(() =>
      legacyTools.agent_account_list.execute({ project: project.id }),
    )) as any;
    expect(listed.accounts.map((it: any) => [it.id, it.name])).toEqual([
      [legacy.id, "Old"],
    ]);
    const renamed = (await as(() =>
      legacyTools.agent_account_rename.execute({
        project: project.id,
        name: "Old",
        new_name: "Older",
      }),
    )) as any;
    expect(renamed).toMatchObject({ id: legacy.id, name: "Older" });

    // The same row, through the new tools.
    const read = (await as(() =>
      alepha
        .inject(AccountTools)
        .account_get.execute({ project: project.id, name: legacy.id }),
    )) as any;
    expect(read).toMatchObject({ name: "Older", provider: "claude" });
  });
});
