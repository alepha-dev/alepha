import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, BadRequestError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { AccountController } from "../src/api/controllers/AccountController.ts";
import { AdminAccountController } from "../src/api/controllers/AdminAccountController.ts";
import { accountProjects } from "../src/api/entities/accountProjects.ts";
import { accounts } from "../src/api/entities/accounts.ts";
import { projectEvents } from "../src/api/entities/projectEvents.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { AccountProviderRegistry } from "../src/api/services/AccountProviderRegistry.ts";
import { AccountService } from "../src/api/services/AccountService.ts";
import {
  type AccountReference,
  AccountUsageRegistry,
} from "../src/api/services/AccountUsageRegistry.ts";
import { AgentAccountService } from "../src/api/services/AgentAccountService.ts";
import { ProjectDeletionService } from "../src/api/services/ProjectDeletionService.ts";
import {
  CoreTestEntities,
  createTestMember,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  accounts = $repository(accounts);
  links = $repository(accountProjects);
  events = $repository(projectEvents);
}

const TOKEN = "cf-token-SECRET-0123456789abcdefWXYZ";

/**
 * Accounts (#Q4958, epic #E206): created with or without a write-only
 * secret, a home row always beside the loans, lent with both projects'
 * `account:lend`, ended from either side, moved with both projects'
 * `account:manage`, defaults per capability cleared by unlend, revoke and
 * move, and a delete refused while a registered use holds it. No response
 * carries the secret.
 */
describe("accounts", () => {
  let alepha: Alepha;
  let rows: Rows;
  let api: AccountController;
  let service: AccountService;
  let agentAccounts: AgentAccountService;
  let violations: RuntimeViolationRecorder;
  let uses: AccountReference[];
  let verdict: "active" | "invalid" | "inconclusive";
  let expiry: string;
  let answered: unknown[];

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-unique-secret-for-the-accounts-spec",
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
    violations = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    api = alepha.inject(AccountController);
    service = alepha.inject(AccountService);
    agentAccounts = alepha.inject(AgentAccountService);
    uses = [];
    verdict = "active";
    expiry = "2030-01-01T00:00:00.000Z";
    answered = [];
    const providers = alepha.inject(AccountProviderRegistry);
    providers.register({
      id: "acme",
      label: "Acme Cloud",
      capabilities: ["deploy", "ingress"],
      secret: "required",
      config: (config) => {
        if (typeof config.accountId !== "string") {
          throw new BadRequestError("accountId is required");
        }
        return { accountId: config.accountId };
      },
      verify: async () => ({
        status: verdict,
        ...(verdict === "invalid" ? { message: "missing Workers: Edit" } : {}),
        expiresAt: expiry,
        config: { accountName: "Acme" },
      }),
      fixedConfig: ["accountId"],
    });
    providers.register({
      id: "installation",
      label: "Installation",
      capabilities: ["code"],
      secret: "none",
    });
    alepha
      .inject(AccountUsageRegistry)
      .registerReferences(async (accountId) =>
        uses.filter((it) => it.name.startsWith(accountId)),
      );
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const seen = <T>(value: T): T => {
    answered.push(value);
    return value;
  };

  const user = async () => {
    const row = await CoreTestEntities.of(alepha).users.create({});
    return { id: row.id, roles: ["user"] } as UserAccountToken;
  };

  const acme = (name = "Acme") => ({
    name,
    provider: "acme",
    config: { accountId: "a1" },
    secret: TOKEN,
  });

  it("declares reasoned request.slow-action overrides on the routes that verify a credential (#Q6224)", ({
    expect,
  }) => {
    for (const action of [
      api.createAccount,
      api.updateAccount,
      api.rotateAccount,
      api.verifyAccount,
    ]) {
      const rule = action.options.rules?.["request.slow-action"];
      expect(rule?.limit).toBe(5_000);
      expect(rule?.reason).toBeTruthy();
    }
  });

  it("creates with and without a secret, sealed, a home row beside it, never answering the secret", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });

    const created = seen(
      await api.createAccount(
        { params: { projectId: home.id }, body: acme() },
        { user: me },
      ),
    );
    expect(created).toMatchObject({
      name: "Acme",
      provider: "acme",
      capabilities: ["deploy", "ingress"],
      config: { accountId: "a1", accountName: "Acme" },
      hint: "WXYZ",
      status: "active",
      expiresAt: "2030-01-01T00:00:00.000Z",
      isHome: true,
      lentTo: [],
    });
    const row = await rows.accounts.getById(created.id);
    expect(row.secret).toBeDefined();
    expect(row.secret).not.toContain(TOKEN);
    expect(await service.secretOf(row)).toBe(TOKEN);
    expect(
      await rows.links.findMany({ where: { accountId: { eq: created.id } } }),
    ).toMatchObject([{ projectId: home.id, defaultFor: [] }]);

    // A secretless provider takes none, and refuses one.
    const installation = seen(
      await api.createAccount(
        {
          params: { projectId: home.id },
          body: { name: "App", provider: "installation" },
        },
        { user: me },
      ),
    );
    expect(installation.hint).toBeUndefined();
    expect(
      (await rows.accounts.getById(installation.id)).secret,
    ).toBeUndefined();
    await expect(
      api.createAccount(
        {
          params: { projectId: home.id },
          body: { name: "App2", provider: "installation", secret: TOKEN },
        },
        { user: me },
      ),
    ).rejects.toThrow(/holds no secret/);

    // A token a provider needs is required, a capability it lacks refused,
    // an unknown provider named, a name unique in its home.
    await expect(
      api.createAccount(
        {
          params: { projectId: home.id },
          body: { ...acme("B"), secret: undefined },
        },
        { user: me },
      ),
    ).rejects.toThrow(/needs its token/);
    await expect(
      api.createAccount(
        {
          params: { projectId: home.id },
          body: { ...acme("C"), capabilities: ["agent"] },
        },
        { user: me },
      ),
    ).rejects.toThrow(/serves deploy, ingress, not agent/);
    await expect(
      api.createAccount(
        {
          params: { projectId: home.id },
          body: { ...acme("D"), provider: "x" },
        },
        { user: me },
      ),
    ).rejects.toThrow(/Unknown account provider "x"/);
    await expect(
      api.createAccount(
        { params: { projectId: home.id }, body: acme() },
        { user: me },
      ),
    ).rejects.toThrow(/already named/);

    // Rotate replaces it; update never takes it.
    seen(
      await api.rotateAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { secret: "cf-token-SECRET-NEW-0123456789-ABCD" },
        },
        { user: me },
      ),
    );
    expect(
      await service.secretOf(await rows.accounts.getById(created.id)),
    ).toBe("cf-token-SECRET-NEW-0123456789-ABCD");
    const listed = seen(
      await api.listAccounts(
        { params: { projectId: home.id }, query: { capability: "deploy" } },
        { user: me },
      ),
    );
    expect(listed.items.map((it) => it.name)).toEqual(["Acme"]);
    seen(
      await alepha
        .inject(AdminAccountController)
        .findAccounts({ query: {} }, { user: { ...me, roles: ["admin"] } }),
    );
    expect(JSON.stringify(answered)).not.toContain("SECRET");
  });

  it("writes no account when its home row fails, and keeps its name free (#Q6420)", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const off = alepha.events.on(
      "repository:create:before",
      ({ tableName }) => {
        if (tableName === "account_projects") {
          throw new Error("simulated home row failure");
        }
      },
    );

    await expect(
      api.createAccount(
        { params: { projectId: home.id }, body: acme() },
        { user: me },
      ),
    ).rejects.toThrow("simulated home row failure");
    off();

    expect(
      await rows.accounts.findMany({ where: { projectId: { eq: home.id } } }),
    ).toEqual([]);
    expect(
      await rows.events.findMany({ where: { projectId: { eq: home.id } } }),
    ).toEqual([]);
    // The name was never taken: the same create now succeeds.
    const created = await api.createAccount(
      { params: { projectId: home.id }, body: acme() },
      { user: me },
    );
    expect(created).toMatchObject({ name: "Acme", isHome: true });
  });

  it("stores a failed or inconclusive verification, and reads an expired account as invalid", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });
    verdict = "invalid";
    const created = await api.createAccount(
      { params: { projectId: home.id }, body: acme() },
      { user: me },
    );
    expect(created).toMatchObject({
      status: "invalid",
      statusMessage: "missing Workers: Edit",
    });
    verdict = "inconclusive";
    expect(
      (
        await api.verifyAccount(
          { params: { projectId: home.id, account: "Acme" } },
          { user: me },
        )
      ).status,
    ).toBe("inconclusive");
    verdict = "active";
    await api.verifyAccount(
      { params: { projectId: home.id, account: "Acme" } },
      { user: me },
    );
    expect((await service.usable(home.id, "deploy")).length).toBe(1);

    // Past its expiry it is invalid at read time, and no longer usable.
    // (A verification that answers an expiry already behind it: `travel()`
    // would fire every cron of the container.)
    expiry = "2020-01-01T00:00:00.000Z";
    await api.verifyAccount(
      { params: { projectId: home.id, account: "Acme" } },
      { user: me },
    );
    expect(
      (
        await api.getAccount(
          { params: { projectId: home.id, account: "Acme" } },
          { user: me },
        )
      ).status,
    ).toBe("invalid");
    expect(await service.usable(home.id, "deploy")).toEqual([]);
    expect(
      await service.refusalFor(home.id, { id: created.id }, "deploy"),
    ).toMatch(/expired/);
  });

  it("refuses a loan the borrower's rank does not grant naming the borrower and its owner, never the home", async ({
    expect,
  }) => {
    const me = await user();
    const alice = await CoreTestEntities.of(alepha).users.create({
      username: "alice",
    });
    const home = await createTestProject(alepha, {
      createdBy: me.id,
      slug: "everyday",
    });
    const borrower = await createTestProject(alepha, {
      createdBy: alice.id,
      slug: "s3-reader",
    });
    const stranger = await createTestProject(alepha, {
      createdBy: alice.id,
      slug: "elsewhere",
    });
    await createTestMember(alepha, borrower, me.id);
    await api.createAccount(
      { params: { projectId: home.id }, body: acme() },
      { user: me },
    );

    await expect(
      api.lendAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { projectId: borrower.id },
        },
        { user: me },
      ),
    ).rejects.toThrow(
      "Project s3-reader, the borrower: Your rank (Member) does not grant account:lend. Ask its owner (alice).",
    );
    // A project the caller is no member of reads as the id it sent: neither
    // its slug nor its owner is told to a stranger.
    const refused = await api
      .lendAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { projectId: stranger.id },
        },
        { user: me },
      )
      .catch((error: Error) => error);
    expect((refused as Error).message).toBe(
      `Project #${stranger.id}, the borrower: Your rank does not grant account:lend. Ask the project owner.`,
    );
    // A move is refused the same way, naming its target.
    await expect(
      api.moveAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { projectId: borrower.id },
        },
        { user: me },
      ),
    ).rejects.toThrow(
      "Project s3-reader, the target: Your rank (Member) does not grant account:manage. Ask its owner (alice).",
    );
  });

  it("lends with account:lend in both projects, narrowed to some capabilities, ended from either side", async ({
    expect,
  }) => {
    const me = await user();
    const member = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const borrower = await createTestProject(alepha, { createdBy: me.id });
    const stranger = await createTestProject(alepha);
    await createTestMember(alepha, home, member.id);
    const created = await api.createAccount(
      { params: { projectId: home.id }, body: acme() },
      { user: me },
    );

    // A plain member reads, and neither changes nor lends.
    expect(
      (
        await api.listAccounts(
          { params: { projectId: home.id }, query: {} },
          { user: member },
        )
      ).items.map((it) => it.name),
    ).toEqual(["Acme"]);
    await expect(
      api.lendAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { projectId: borrower.id },
        },
        { user: member },
      ),
    ).rejects.toThrow();
    await expect(
      api.revokeAccount(
        { params: { projectId: home.id, account: "Acme" } },
        { user: member },
      ),
    ).rejects.toThrow();
    // A borrower the caller holds no rank in is refused.
    await expect(
      api.lendAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { projectId: stranger.id },
        },
        { user: me },
      ),
    ).rejects.toThrow();

    const lent = await api.lendAccount(
      {
        params: { projectId: home.id, account: "Acme" },
        body: { projectId: borrower.id, capabilities: ["ingress"] },
      },
      { user: me },
    );
    expect(lent.lentTo).toEqual([
      expect.objectContaining({ id: borrower.id, capabilities: ["ingress"] }),
    ]);
    const borrowed = await api.getAccount(
      { params: { projectId: borrower.id, account: "Acme" } },
      { user: me },
    );
    expect(borrowed).toMatchObject({
      isHome: false,
      capabilities: ["ingress"],
      accountCapabilities: ["deploy", "ingress"],
    });
    expect(borrowed.lentTo).toBeUndefined();
    expect(await service.usable(borrower.id, "deploy")).toEqual([]);
    expect(
      await service.refusalFor(borrower.id, { id: created.id }, "deploy"),
    ).toMatch(/does not serve deploy/);
    await expect(
      api.setDefaultAccount(
        {
          params: { projectId: borrower.id, account: "Acme" },
          body: { capability: "deploy" },
        },
        { user: me },
      ),
    ).rejects.toThrow(/Nothing takes a default account for deploy/);

    // The borrower cannot change what it was lent.
    await expect(
      api.revokeAccount(
        { params: { projectId: borrower.id, account: "Acme" } },
        { user: me },
      ),
    ).rejects.toThrow(/home project manages it/);

    // A use in the borrower holds the loan; once gone, the borrower ends it.
    uses.push({
      name: `${created.id} tunnel`,
      projectId: borrower.id,
      capability: "ingress",
    });
    await expect(
      api.unlendAccount(
        {
          params: {
            projectId: borrower.id,
            account: "Acme",
            borrowerId: borrower.id,
          },
        },
        { user: me },
      ),
    ).rejects.toThrow(/repoint them before its loan ends/);
    uses.length = 0;
    await api.unlendAccount(
      {
        params: {
          projectId: borrower.id,
          account: "Acme",
          borrowerId: borrower.id,
        },
      },
      { user: me },
    );
    expect(
      (
        await api.listAccounts(
          { params: { projectId: borrower.id }, query: {} },
          { user: me },
        )
      ).items,
    ).toEqual([]);

    // The home row is never ended as a loan.
    await expect(
      api.unlendAccount(
        {
          params: { projectId: home.id, account: "Acme", borrowerId: home.id },
        },
        { user: me },
      ),
    ).rejects.toThrow(/move or delete it instead/);
  });

  it("rings the home's bell for every provider: added, revoked, deleted, and an account that stops working, once (#Q5082)", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const names = async () =>
      (
        await rows.events.findMany({
          where: { projectId: { eq: home.id } },
        })
      )
        .map((it) => it.name)
        .sort();

    const created = await api.createAccount(
      { params: { projectId: home.id }, body: acme() },
      { user: me },
    );
    expect(await names()).toEqual(["account.created"]);

    // A check that turns an active account invalid rings once; the next
    // one finding it invalid again is silent, and one passing is too.
    verdict = "invalid";
    await service.reverify(await rows.accounts.getById(created.id));
    await service.reverify(await rows.accounts.getById(created.id));
    verdict = "active";
    await service.reverify(await rows.accounts.getById(created.id));
    expect(await names()).toEqual(["account.created", "account.invalid"]);
    const [invalid] = await rows.events.findMany({
      where: { projectId: { eq: home.id }, name: { eq: "account.invalid" } },
    });
    expect(invalid!.fields).toMatchObject({
      account: "Acme",
      provider: "acme",
      reason: "missing Workers: Edit",
    });

    await api.revokeAccount(
      { params: { projectId: home.id, account: "Acme" } },
      { user: me },
    );
    await api.deleteAccount(
      { params: { projectId: home.id, account: created.id } },
      { user: me },
    );
    expect(await names()).toEqual([
      "account.created",
      "account.deleted",
      "account.invalid",
      "account.revoked",
    ]);
    const all = await rows.events.findMany({
      where: { projectId: { eq: home.id } },
    });
    expect(JSON.stringify(all)).not.toContain(TOKEN);
  });

  it("keeps one default per capability, cleared by unlend, revoke and move", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const borrower = await createTestProject(alepha, { createdBy: me.id });
    const target = await createTestProject(alepha, { createdBy: me.id });
    const first = await api.createAccount(
      { params: { projectId: home.id }, body: acme("First") },
      { user: me },
    );
    const second = await api.createAccount(
      { params: { projectId: home.id }, body: acme("Second") },
      { user: me },
    );

    // Nothing reads a default for deploy (#Q5081): never offered, never set.
    await expect(
      api.setDefaultAccount(
        {
          params: { projectId: home.id, account: "Second" },
          body: { capability: "deploy" },
        },
        { user: me },
      ),
    ).rejects.toThrow(/Nothing takes a default account for deploy/);
    expect(
      (
        await api.listAccounts(
          { params: { projectId: home.id }, query: {} },
          { user: me },
        )
      ).items.flatMap((it) => [...it.defaultFor, ...(it.defaultSetFor ?? [])]),
    ).not.toContain("deploy");

    // The oldest usable stands in until one is set by hand.
    expect((await service.defaultFor(home.id, "ingress"))?.id).toBe(first.id);
    expect(
      await service.defaultFor(home.id, "ingress", { fallback: false }),
    ).toBeUndefined();
    const set = await api.setDefaultAccount(
      {
        params: { projectId: home.id, account: "Second" },
        body: { capability: "ingress" },
      },
      { user: me },
    );
    expect(set.defaultFor).toEqual(["ingress"]);
    expect((await service.defaultFor(home.id, "ingress"))?.id).toBe(second.id);
    await api.setDefaultAccount(
      {
        params: { projectId: home.id, account: "First" },
        body: { capability: "ingress" },
      },
      { user: me },
    );
    const links = await rows.links.findMany({
      where: { projectId: { eq: home.id } },
    });
    expect(
      links
        .filter((it) => it.defaultFor.includes("ingress"))
        .map((it) => it.accountId),
    ).toEqual([first.id]);

    // Unlend: the borrower's default goes with its row.
    await api.lendAccount(
      {
        params: { projectId: home.id, account: "First" },
        body: { projectId: borrower.id },
      },
      { user: me },
    );
    await api.setDefaultAccount(
      {
        params: { projectId: borrower.id, account: "First" },
        body: { capability: "ingress" },
      },
      { user: me },
    );
    await api.unlendAccount(
      {
        params: {
          projectId: home.id,
          account: "First",
          borrowerId: borrower.id,
        },
      },
      { user: me },
    );
    expect(await service.defaultFor(borrower.id, "ingress")).toBeUndefined();

    // Revoke: no project's default any more, its secret wiped.
    await api.revokeAccount(
      { params: { projectId: home.id, account: "First" } },
      { user: me },
    );
    const revoked = await rows.accounts.getById(first.id);
    expect(revoked.secret).toBeUndefined();
    expect(
      (
        await rows.links.findMany({ where: { accountId: { eq: first.id } } })
      ).flatMap((it) => it.defaultFor),
    ).toEqual([]);
    expect((await service.defaultFor(home.id, "ingress"))?.id).toBe(second.id);

    // Move: the old home keeps no row and loses its default; a loan to the
    // target becomes its home row.
    await api.setDefaultAccount(
      {
        params: { projectId: home.id, account: "Second" },
        body: { capability: "ingress" },
      },
      { user: me },
    );
    await api.lendAccount(
      {
        params: { projectId: home.id, account: "Second" },
        body: { projectId: target.id, capabilities: ["ingress"] },
      },
      { user: me },
    );
    const moved = await api.moveAccount(
      {
        params: { projectId: home.id, account: "Second" },
        body: { projectId: target.id },
      },
      { user: me },
    );
    expect(moved.wasDefaultFor).toEqual(["ingress"]);
    expect(moved.account).toMatchObject({
      isHome: true,
      capabilities: ["deploy", "ingress"],
      home: { id: target.id },
    });
    expect(
      await rows.links.findMany({ where: { accountId: { eq: second.id } } }),
    ).toMatchObject([{ projectId: target.id }]);
    expect(await service.defaultFor(home.id, "ingress")).toBeUndefined();
  });

  it("moves with account:manage in both projects, a name clash and a use in the old home refused", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const target = await createTestProject(alepha, { createdBy: me.id });
    const stranger = await createTestProject(alepha);
    const created = await api.createAccount(
      { params: { projectId: home.id }, body: acme() },
      { user: me },
    );
    await expect(
      api.moveAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { projectId: stranger.id },
        },
        { user: me },
      ),
    ).rejects.toThrow();
    const clash = await api.createAccount(
      { params: { projectId: target.id }, body: acme() },
      { user: me },
    );
    await expect(
      api.moveAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { projectId: target.id },
        },
        { user: me },
      ),
    ).rejects.toThrow(/already has an account named "Acme"/);
    await api.deleteAccount(
      { params: { projectId: target.id, account: clash.id } },
      { user: me },
    );
    uses.push({
      name: `${created.id} acme/production`,
      projectId: home.id,
      capability: "deploy",
    });
    await expect(
      api.moveAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { projectId: target.id },
        },
        { user: me },
      ),
    ).rejects.toThrow(/repoint them before it leaves this project/);
  });

  it("checks a widened account again, keeps its loans at what they had, and never moves a used one to another provider account", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const borrower = await createTestProject(alepha, { createdBy: me.id });
    const created = await api.createAccount(
      {
        params: { projectId: home.id },
        body: { ...acme(), capabilities: ["ingress"] },
      },
      { user: me },
    );
    await api.lendAccount(
      {
        params: { projectId: home.id, account: "Acme" },
        body: { projectId: borrower.id },
      },
      { user: me },
    );

    // The only account stands in as the default, and was never set as one.
    const [listed] = (
      await api.listAccounts(
        { params: { projectId: home.id }, query: {} },
        { user: me },
      )
    ).items;
    expect(listed).toMatchObject({
      defaultFor: ["ingress"],
      defaultSetFor: [],
    });

    // The token lacks what deploy needs: widening says so.
    verdict = "invalid";
    const widened = await api.updateAccount(
      {
        params: { projectId: home.id, account: "Acme" },
        body: { capabilities: ["ingress", "deploy"] },
      },
      { user: me },
    );
    expect(widened).toMatchObject({
      capabilities: ["deploy", "ingress"],
      status: "invalid",
    });
    // Widening is not lending: the borrower keeps ingress only.
    const loan = await rows.links.findOne({
      where: {
        accountId: { eq: created.id },
        projectId: { eq: borrower.id },
      },
    });
    expect(loan?.capabilities).toEqual(["ingress"]);

    // In use, it stays on its provider account.
    uses.push({
      name: `${created.id} acme/production`,
      projectId: home.id,
      capability: "ingress",
    });
    await expect(
      api.updateAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { config: { accountId: "a2" } },
        },
        { user: me },
      ),
    ).rejects.toThrow(/repoint them before its accountId changes/);
    uses.length = 0;
    expect(
      (
        await api.updateAccount(
          {
            params: { projectId: home.id, account: "Acme" },
            body: { config: { accountId: "a2" } },
          },
          { user: me },
        )
      ).config,
    ).toMatchObject({ accountId: "a2" });
  });

  it("refuses a delete, and a narrowing, while a registered use holds the account, and guards its home project", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });
    const created = await api.createAccount(
      { params: { projectId: home.id }, body: acme() },
      { user: me },
    );
    uses.push({
      name: `${created.id} acme/production`,
      projectId: home.id,
      capability: "deploy",
    });
    await expect(
      api.deleteAccount(
        { params: { projectId: home.id, account: "Acme" } },
        { user: me },
      ),
    ).rejects.toThrow(
      /used by .*acme\/production: repoint them before it is deleted/,
    );
    await expect(
      api.updateAccount(
        {
          params: { projectId: home.id, account: "Acme" },
          body: { capabilities: ["ingress"] },
        },
        { user: me },
      ),
    ).rejects.toThrow(/before it stops serving deploy/);
    // Dropping a capability nothing uses is fine, and renames with it.
    const updated = await api.updateAccount(
      {
        params: { projectId: home.id, account: "Acme" },
        body: { name: "Acme prod", capabilities: ["deploy"] },
      },
      { user: me },
    );
    expect(updated).toMatchObject({
      name: "Acme prod",
      capabilities: ["deploy"],
    });

    // A live account holds its home project back.
    const deletion = alepha.inject(ProjectDeletionService);
    await expect(deletion.assertDeletable(home.id)).rejects.toThrow(
      /home of the account Acme prod/,
    );

    uses.length = 0;
    await api.deleteAccount(
      { params: { projectId: home.id, account: "Acme prod" } },
      { user: me },
    );
    expect(await rows.accounts.count({})).toBe(0);
    expect(await rows.links.count({})).toBe(0);
    await deletion.assertDeletable(home.id);
  });

  it("lists accounts across multiple capabilities and >10 agent accounts with bounded queries and no runtime violations (#Q5365)", async ({
    expect,
  }) => {
    const me = await user();
    const home = await createTestProject(alepha, { createdBy: me.id });

    // Create accounts covering 4 capabilities: deploy, ingress, code, and 12 agent accounts.
    const cloud = await api.createAccount(
      { params: { projectId: home.id }, body: acme() },
      { user: me },
    );
    await api.createAccount(
      {
        params: { projectId: home.id },
        body: {
          name: "GitHub App",
          provider: "installation",
          capabilities: ["code"],
          config: {},
        },
      },
      { user: me },
    );
    const createdAgents: Array<
      Awaited<ReturnType<AgentAccountService["create"]>>
    > = [];
    for (let i = 0; i < 12; i++) {
      createdAgents.push(
        await agentAccounts.create(
          home.id,
          {
            name: `Claude ${i}`,
            agent: "claude",
            kind: "subscription",
            secret: `sk-ant-oat01-${String(i).padStart(2, "0")}-0123456789abcdef`,
          },
          me,
        ),
      );
    }
    // Explicitly pick agent #5 as default to verify default calculation in memory.
    await agentAccounts.setDefault(home.id, createdAgents[5]!.id);

    const rules = alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;
    violations.clear();

    const reads: Record<string, number> = {};
    alepha.events.on("repository:read:before", ({ tableName }) => {
      reads[tableName] = (reads[tableName] ?? 0) + 1;
    });

    const allResources = await rules.runUnit(
      { kind: "request", route: "/api/projects/:projectId/accounts" },
      () => service.list(home.id),
    );
    violations.expectNone();
    expect(allResources).toHaveLength(14);
    expect(allResources.find((a) => a.id === cloud.id)?.defaultFor).toEqual([
      "ingress",
    ]);
    expect(
      allResources.find((a) => a.id === createdAgents[5]!.id)?.defaultFor,
    ).toEqual(["agent"]);
    expect(reads.accounts).toBeLessThanOrEqual(1);
    expect(reads.account_projects).toBeLessThanOrEqual(2);

    reads.accounts = 0;
    reads.account_projects = 0;
    violations.clear();

    const agentList = await rules.runUnit(
      { kind: "request", route: "/api/projects/:projectId/agent-accounts" },
      () => agentAccounts.list(home.id),
    );
    violations.expectNone();
    expect(agentList).toHaveLength(12);
    expect(agentList.filter((a) => a.isDefault).map((a) => a.id)).toEqual([
      createdAgents[5]!.id,
    ]);
    expect(reads.accounts).toBeLessThanOrEqual(1);
    expect(reads.account_projects).toBeLessThanOrEqual(2);
  });
});
