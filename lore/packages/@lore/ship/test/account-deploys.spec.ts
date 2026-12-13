import {
  AccountService,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import { accounts, machineProjects, machines } from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { CloudflareDeployClient } from "alepha/cli/infra-lib";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  AppController,
  CloudflareAccountService,
  CloudflareProbeService,
  DeployGate,
  DeployService,
  LoreShipApi,
  RollbackService,
  TeardownService,
} from "../src/api/index.ts";
import { appInstances, deployments } from "../src/schemas/index.ts";
import { MemoryCloudflareProbeService } from "../src/testing/index.ts";
import { APP_TABS } from "../src/web/app/components/project/apps/appTabs.ts";

/**
 * A copy deploying through a Cloudflare account rather than a machine (#Q4959,
 * epic #E206): the deploy, its rollback and its teardown open the account's
 * token, and every refusal the gate owes an account is said before anything
 * reaches Cloudflare.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

const CF = "0123456789abcdef0123456789abcdef";
const OTHER_CF = "fedcba9876543210fedcba9876543210";
const TOKEN = "cf-token-for-account-deploys-0001";

class TestRows {
  public readonly instances = $repository(appInstances);
  public readonly deployments = $repository(deployments);
  public readonly accounts = $repository(accounts);
  public readonly machines = $repository(machines);
  public readonly loans = $repository(machineProjects);
}

/**
 * The teardown's Cloudflare adapter, scripted: it records the credential it
 * was handed and removes everything it is asked to.
 */
class TestTeardownService extends TeardownService {
  public used: Array<{ apiToken: string; accountId: string }> = [];
  protected override adapter(): never {
    return {
      use: (credential: { apiToken: string; accountId: string }) => {
        this.used.push(credential);
        return {
          teardownRecorded: async (record: Record<string, unknown>) => ({
            removed: Object.keys(record),
            kept: [],
            failed: [],
          }),
        };
      },
    } as never;
  }
}

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with({
    provide: CloudflareProbeService,
    use: MemoryCloudflareProbeService,
  });
  alepha.with({ provide: TeardownService, use: TestTeardownService });
  alepha.with(LoreShipApi);
  alepha.with(TestRows);
  await alepha.start();
  return alepha;
};

describe("a copy deploying through an account", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const aUser = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    return { id: created.data.id, roles: created.data.roles };
  };

  const aProject = async (user: { id: string }) => {
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch(
          { body: { title: `Acct ${crypto.randomUUID().slice(0, 8)}` } },
          { user },
        )
    ).data;
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "ship" },
        body: { enabled: true },
      },
      { user },
    );
    return project;
  };

  /**
   * A user, a project with Ship, a Cloudflare account it holds and one copy.
   */
  const world = async (
    account: { capabilities?: string[]; cloudflare?: string } = {},
  ) => {
    const user = await aUser();
    const project = await aProject(user);
    const created = await alepha.inject(AccountService).create(
      project.id,
      {
        name: "cf-main",
        provider: "cloudflare",
        capabilities: account.capabilities ?? ["deploy", "ingress"],
        config: { accountId: account.cloudflare ?? CF },
        secret: TOKEN,
      } as never,
      user as never,
    );
    const instance = (
      await alepha.inject(AppController).createApp.fetch(
        {
          params: { projectId: project.id },
          body: { app: "my-app", env: "east-preview" },
        },
        { user },
      )
    ).data;
    return { user, project, account: created, instance };
  };

  const pointAt = async (
    w: { user: { id: string }; project: { id: number } },
    accountId: string | null,
  ) =>
    (
      await alepha.inject(AppController).updateApp.fetch(
        {
          params: {
            projectId: w.project.id,
            app: "my-app",
            env: "east-preview",
          },
          body: { accountId },
        },
        { user: w.user },
      )
    ).data;

  /**
   * A queued run, with every collaborator past the gate scripted and the
   * runner recording the credential it was handed.
   */
  const queuedRun = async (w: {
    project: { id: number };
    instance: { id: string };
  }) => {
    const rows = alepha.inject(TestRows);
    const row = await rows.deployments.create({
      projectId: w.project.id,
      instanceId: w.instance.id,
      app: "my-app",
      tag: "latest",
      sha256: "a".repeat(64),
      status: "queued",
    } as never);
    const credentials: Array<{ apiToken: string; accountId: string }> = [];
    Object.assign(
      alepha.inject(DeployService) as unknown as Record<string, unknown>,
      {
        artifacts: {
          findOne: async () => ({ id: "x", sha256: "y", runtime: "workerd" }),
        },
        secrets: {
          ensureGenerated: async () => {},
          ensureDefault: async () => {},
          open: async () => ({}),
        },
        runner: {
          run: async (input: {
            credential: { apiToken: string; accountId: string };
          }) => {
            credentials.push(input.credential);
            return {
              urls: ["https://example.test"],
              resources: { worker: "my-app-east-preview" },
            };
          },
        },
      },
    );
    return { row, credentials };
  };

  describe("deploying", () => {
    it("opens the account's token for its Cloudflare account and records the account as where the name lives", async ({
      expect,
    }) => {
      const w = await world();
      const pointed = await pointAt(w, w.account.id);
      expect(pointed.accountId).toBe(w.account.id);
      expect(pointed.account).toEqual({
        id: w.account.id,
        name: "cf-main",
        provider: "cloudflare",
      });

      const { row, credentials } = await queuedRun(w);
      await alepha.inject(DeployService).run(row as never);

      expect(credentials).toEqual([{ apiToken: TOKEN, accountId: CF }]);
      const after = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      expect(after?.resourceAccountId).toBe(w.account.id);
      expect(after?.resourceName).toBeTruthy();
      const used = await alepha
        .inject(TestRows)
        .accounts.findById(w.account.id);
      expect(used?.lastUsedAt).toBeTruthy();
    });

    it("unlocks the Deploy and Environment tabs", async ({ expect }) => {
      const w = await world();
      const pointed = await pointAt(w, w.account.id);
      const deploy = APP_TABS.find((tab) => tab.route === "appDeploy");
      const environment = APP_TABS.find(
        (tab) => tab.route === "appEnvironment",
      );
      expect(deploy?.unlockedBy?.(pointed as never)).toBe(true);
      expect(environment?.unlockedBy?.(pointed as never)).toBe(true);
    });

    it("refuses a machine for an account's copy, and an account for a machine's", async ({
      expect,
    }) => {
      const w = await world();
      const rows = alepha.inject(TestRows);
      const machine = await rows.machines.create({
        projectId: w.project.id,
        slug: "vps-1",
      });
      await rows.loans.create({
        machineId: machine.id,
        projectId: w.project.id,
      });
      const update = async (body: {
        machineId?: string | null;
        accountId?: string | null;
      }) =>
        (
          await alepha.inject(AppController).updateApp.fetch(
            {
              params: {
                projectId: w.project.id,
                app: "my-app",
                env: "east-preview",
              },
              body,
            },
            { user: w.user },
          )
        ).data;

      await pointAt(w, w.account.id);
      await expect(update({ machineId: machine.id })).rejects.toThrow(
        /runs as a Cloudflare Worker/,
      );

      // Cleared first, the machine is taken, and no account is left on it.
      await pointAt(w, null);
      const onMachine = await update({ machineId: machine.id });
      expect(onMachine.machineId).toBe(machine.id);
      expect(onMachine.accountId).toBeUndefined();
      await expect(pointAt(w, w.account.id)).rejects.toThrow(
        /deploys to a machine/,
      );

      // Both in one request: the machine goes, the account is taken.
      const onAccount = await update({
        machineId: null,
        accountId: w.account.id,
      });
      expect(onAccount.accountId).toBe(w.account.id);
      expect(onAccount.machineId).toBeUndefined();
    });
  });

  describe("refusing", () => {
    it("refuses a revoked account at the gate", async ({ expect }) => {
      const w = await world();
      await pointAt(w, w.account.id);
      await alepha
        .inject(AccountService)
        .revoke(w.project.id, w.account.id, w.user as never);

      const instance = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      await expect(
        alepha.inject(DeployGate).assert(instance as never),
      ).rejects.toThrow(/revoked/);
    });

    it("refuses an expired account at the gate", async ({ expect }) => {
      const w = await world();
      await pointAt(w, w.account.id);
      await alepha.inject(TestRows).accounts.updateById(w.account.id, {
        expiresAt: "2001-01-01T00:00:00.000Z",
      });

      const instance = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      await expect(
        alepha.inject(DeployGate).assert(instance as never),
      ).rejects.toThrow(/expired/);
    });

    it("refuses an account that does not serve deploy", async ({ expect }) => {
      const w = await world({ capabilities: ["ingress"] });
      await expect(pointAt(w, w.account.id)).rejects.toThrow(/deploy/);

      // And at the gate, for a row that names it anyway.
      await alepha
        .inject(TestRows)
        .instances.updateById(w.instance.id, { accountId: w.account.id });
      const instance = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      await expect(
        alepha.inject(DeployGate).assert(instance as never),
      ).rejects.toThrow(/deploy/);
    });

    it("refuses an account another project holds and never lent here", async ({
      expect,
    }) => {
      const w = await world();
      const other = await aProject(w.user);
      const foreign = await alepha.inject(AccountService).create(
        other.id,
        {
          name: "cf-other",
          provider: "cloudflare",
          capabilities: ["deploy"],
          config: { accountId: CF },
          secret: TOKEN,
        } as never,
        w.user as never,
      );

      await expect(pointAt(w, foreign.id)).rejects.toThrow();
      await alepha
        .inject(TestRows)
        .instances.updateById(w.instance.id, { accountId: foreign.id });
      const instance = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      await expect(
        alepha.inject(DeployGate).assert(instance as never),
      ).rejects.toThrow();

      // Lent with `deploy`, the same copy may use it.
      await alepha
        .inject(AccountService)
        .lend(other.id, foreign.id, w.project.id, w.user as never, ["deploy"]);
      const target = await alepha.inject(DeployGate).assert(instance as never);
      expect(target.kind).toBe("account");
    });
  });

  describe("rolling back and tearing down", () => {
    it("asks Cloudflare with the account's token for a rollback", async ({
      expect,
    }) => {
      const w = await world();
      await pointAt(w, w.account.id);
      const rows = alepha.inject(TestRows);
      await rows.instances.updateById(w.instance.id, {
        resourceName: "acct-my-app-east-preview",
      });
      const deployment = await rows.deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        app: "my-app",
        tag: "1.2.3",
        sha256: "e".repeat(64),
        status: "succeeded",
        versionId: "v1",
      } as never);

      const seen: string[] = [];
      const original = CloudflareDeployClient.prototype.listVersions;
      CloudflareDeployClient.prototype.listVersions = async function (
        this: unknown,
        name: string,
      ) {
        const self = this as { options?: { accountId?: string } };
        seen.push(`${name}@${self.options?.accountId ?? CF}`);
        return [{ id: "v1" }];
      } as never;
      try {
        const plan = await alepha
          .inject(RollbackService)
          .plan(w.project.id, deployment.id);
        expect(plan.path).toBe("version");
      } finally {
        CloudflareDeployClient.prototype.listVersions = original;
      }
      expect(seen[0]).toMatch(/^acct-my-app-east-preview@/);
    });

    it("tears down what the copy recorded with the account's token", async ({
      expect,
    }) => {
      const w = await world();
      await pointAt(w, w.account.id);
      await alepha.inject(TestRows).instances.updateById(w.instance.id, {
        resources: JSON.stringify({ worker: "my-app-east-preview" }),
      });
      const instance = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);

      const teardown = alepha.inject(TeardownService) as TestTeardownService;
      const result = await teardown.destroy(instance as never);

      expect(teardown.used).toEqual([{ apiToken: TOKEN, accountId: CF }]);
      expect(result.removed).toEqual(["worker"]);
    });
  });

  describe("repointing a deployed copy to another account", () => {
    /**
     * A copy that deployed through one account, and a second account writing
     * into `cloudflare`.
     */
    const deployedOnAccount = async (cloudflare: string) => {
      const w = await world();
      await pointAt(w, w.account.id);
      await alepha.inject(TestRows).instances.updateById(w.instance.id, {
        resourceName: "kept-my-app-east-preview",
        resourceAccountId: w.account.id,
        resources: JSON.stringify({
          worker: "kept-my-app-east-preview",
          d1: { name: "kept-my-app-east-preview", id: "d1-1" },
        }),
      });
      const next = await alepha.inject(AccountService).create(
        w.project.id,
        {
          name: "cf-next",
          provider: "cloudflare",
          capabilities: ["deploy"],
          config: { accountId: cloudflare },
          secret: TOKEN,
        } as never,
        w.user as never,
      );
      return { ...w, next };
    };

    it("keeps every name, and redeploys into the same resources", async ({
      expect,
    }) => {
      const w = await deployedOnAccount(CF);
      const pointed = await pointAt(w, w.next.id);
      expect(pointed.accountId).toBe(w.next.id);

      const before = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      expect(before?.resourceName).toBe("kept-my-app-east-preview");

      const asked: string[] = [];
      const { row } = await queuedRun(w);
      const service = alepha.inject(DeployService) as unknown as {
        runner: { run: (input: { name: string }) => Promise<unknown> };
      };
      const run = service.runner.run;
      service.runner.run = async (input) => {
        asked.push(input.name);
        return run(input);
      };
      await alepha.inject(DeployService).run(row as never);

      // The same name, so ensureD1 / ensureR2 find what the first account
      // created: nothing is recreated.
      expect(asked).toEqual(["kept-my-app-east-preview"]);
      const after = await alepha
        .inject(TestRows)
        .instances.findById(w.instance.id);
      expect(after?.resourceAccountId).toBe(w.next.id);
    });

    it("refuses an account for another Cloudflare account", async ({
      expect,
    }) => {
      const w = await deployedOnAccount(OTHER_CF);
      await expect(pointAt(w, w.next.id)).rejects.toThrow(
        /another one: its next deploy would create an empty Worker/,
      );
    });

    it("refuses it too when the account is cleared first, in the same request or before", async ({
      expect,
    }) => {
      const w = await deployedOnAccount(OTHER_CF);
      const update = (body: Record<string, unknown>) =>
        alepha.inject(AppController).updateApp.fetch(
          {
            params: {
              projectId: w.project.id,
              app: "my-app",
              env: "east-preview",
            },
            body: body as never,
          },
          { user: w.user },
        );
      await expect(
        update({ machineId: null, accountId: w.next.id }),
      ).rejects.toThrow(/another one: its next deploy/);
      await update({ accountId: null });
      await expect(pointAt(w, w.next.id)).rejects.toThrow(
        /another one: its next deploy/,
      );
    });
  });

  describe("ingress", () => {
    it("hands the project's default ingress account to the front door", async ({
      expect,
    }) => {
      const w = await world();
      await alepha
        .inject(AccountService)
        .setDefault(w.project.id, w.account.id, "ingress");

      const credential = await alepha
        .inject(CloudflareAccountService)
        .ingressCredential(w.project.id);

      expect(credential).toMatchObject({
        accountId: w.account.id,
        apiToken: TOKEN,
        cloudflareAccountId: CF,
      });
    });

    it("refuses when no account serves ingress", async ({ expect }) => {
      const w = await world({ capabilities: ["deploy"] });
      await expect(
        alepha.inject(CloudflareAccountService).ingressCredential(w.project.id),
      ).rejects.toThrow(/No Cloudflare account serves ingress/);
    });
  });
});
