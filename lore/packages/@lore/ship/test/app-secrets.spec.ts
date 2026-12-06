import { ProjectCapabilityController, ProjectController } from "@lore/core/api";
import { hostProjects, hosts } from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ValidationError } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AppController,
  AppSecretController,
  AppSecretService,
  AppService,
  CredentialSealService,
  DeployService,
  LoreShipApi,
} from "../src/api/index.ts";
import { setAppSecretBodySchema } from "../src/api/schemas/setAppSecretBodySchema.ts";
import {
  appInstances,
  appSecrets,
  artifacts,
  deployments,
  stackEnvironments,
  stacks,
} from "../src/schemas/index.ts";

/**
 * What one deployed copy runs with.
 *
 * ⚠️ **The property the whole quest turns on is that no read path answers a
 * value** - not to a member, not to the owner, not on the way back out of the
 * write that set it. Everything else here is a refusal, and the refusals are
 * the feature: a `DATABASE_URL` stored under that name would either be
 * overwritten silently or, worse, win and point a fresh deploy at somebody
 * else's database.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({ username: z.string(), email: z.email() });

class TestRows {
  public readonly secrets = $repository(appSecrets);
  public readonly hosts = $repository(hosts);
  public readonly grants = $repository(hostProjects);
  public readonly instances = $repository(appInstances);
  public readonly artifacts = $repository(artifacts);
  public readonly deployments = $repository(deployments);
  public readonly stacks = $repository(stacks);
  public readonly stackEnvironments = $repository(stackEnvironments);
}

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      // ⚠️ Required, not decoration. `CredentialSealService` refuses the
      // published default secret in EVERY environment, tests included, so a
      // spec that seals without setting this fails at the first `set`.
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
      // The sink this Lore writes into the copies it enrols (#Q4778).
      PUBLIC_URL: "https://lore.example.test/",
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreShipApi);
  alepha.with(TestRows);
  await alepha.start();
  return alepha;
};

describe("a deployed copy's environment", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await setup();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /**
   * An owner, a project with Apps and `deploy` on, and one copy.
   */
  const world = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    const user = { id: created.data.id, roles: created.data.roles };

    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch(
          { body: { title: `Env ${crypto.randomUUID().slice(0, 8)}` } },
          { user },
        )
    ).data;

    // ⚠️ `deploy`, not `track`. The write endpoints take that option, and a
    // project with telemetry on and deploys off must not reach them.
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "ship" },
        body: { enabled: true, options: { deploy: true } },
      },
      { user },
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

    return { user, project, instance };
  };

  const set = async (
    world: {
      user: { id: string };
      project: { id: number };
      instance: { id: string };
    },
    key: string,
    value: string,
  ) =>
    await alepha.inject(AppSecretController).setAppSecret.fetch(
      {
        params: { projectId: world.project.id, instanceId: world.instance.id },
        body: { key, value },
      },
      { user: world.user },
    );

  const list = async (world: {
    user: { id: string };
    project: { id: number };
    instance: { id: string };
  }) =>
    (
      await alepha.inject(AppSecretController).listAppSecrets.fetch(
        {
          params: {
            projectId: world.project.id,
            instanceId: world.instance.id,
          },
        },
        { user: world.user },
      )
    ).data;

  describe("what a read path may say", () => {
    it("never answers a value, on the write or on the list", async ({
      expect,
    }) => {
      const w = await world();

      const written = await set(w, "STRIPE_SECRET_KEY", "sk_live_abcdefghijkl");
      const listed = await list(w);

      // The response schema is a `pick` allowlist, so the sealed column is not
      // merely absent from the object - it cannot be added by being forgotten.
      const keys = Object.keys(written.data).sort();
      expect(keys).not.toContain("valueSealed");
      expect(JSON.stringify(listed)).not.toContain("sk_live_abcdefghijkl");
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0].key).toBe("STRIPE_SECRET_KEY");
    });

    it("masks to a prefix, and says nothing at all about a short value", async ({
      expect,
    }) => {
      // ⚠️ Four characters of a six-character secret is not a hint, it is most
      // of the secret. The threshold is what makes the mask honest.
      const w = await world();

      await set(w, "LONG_ONE", "sk_live_abcdefghijkl");
      await set(w, "SHORT_ONE", "hunter2");

      const items = (await list(w)).items;
      const byKey = Object.fromEntries(items.map((it) => [it.key, it]));
      expect(byKey.LONG_ONE.valuePrefix).toBe("sk_l");
      expect(byKey.SHORT_ONE.valuePrefix).toBe("");
    });
  });

  /**
   * Variables and secrets (#Q2467): a key the app's manifest declares
   * `secret: false` is stored readable and shown; everything else stays
   * write-only. The kind follows the declaration, never the caller.
   */
  describe("variables the app declared secret: false", () => {
    const declaring = async (w: Awaited<ReturnType<typeof world>>) => {
      await alepha.inject(TestRows).artifacts.create({
        projectId: w.project.id,
        app: "my-app",
        tag: "latest",
        runtime: "node",
        runtimes: ["node"],
        format: "archive",
        sha256: "a".repeat(64),
        size: 10,
        fileId: crypto.randomUUID(),
        manifest: JSON.stringify({
          secrets: [{ name: "STRIPE_KEY", description: "Stripe API key" }],
          variables: [{ name: "PUBLIC_URL", description: "Public origin" }],
        }),
      });
      return w;
    };

    it("lists what the app declares, with each key's kind and description", async ({
      expect,
    }) => {
      const w = await declaring(await world());

      expect((await list(w)).declared).toEqual([
        { name: "PUBLIC_URL", description: "Public origin", kind: "variable" },
        { name: "STRIPE_KEY", description: "Stripe API key", kind: "secret" },
      ]);
    });

    it("shows a declared variable's value, and never a secret's", async ({
      expect,
    }) => {
      const w = await declaring(await world());

      await set(w, "PUBLIC_URL", "https://example.test");
      await set(w, "STRIPE_KEY", "sk_live_abcdefghijkl");
      const byKey = Object.fromEntries(
        (await list(w)).items.map((it) => [it.key, it]),
      );

      expect(byKey.PUBLIC_URL.kind).toBe("variable");
      expect(byKey.PUBLIC_URL.value).toBe("https://example.test");
      expect(byKey.STRIPE_KEY.kind).toBe("secret");
      expect(byKey.STRIPE_KEY.value).toBeUndefined();
      expect(JSON.stringify(await list(w))).not.toContain(
        "sk_live_abcdefghijkl",
      );
    });

    it("stores an undeclared key as a secret", async ({ expect }) => {
      const w = await declaring(await world());

      await set(w, "SOMETHING_ELSE", "https://example.test");

      const [item] = (await list(w)).items;
      expect(item.kind).toBe("secret");
      expect(item.value).toBeUndefined();
    });

    it("drops the readable copy when a variable is set again as a secret", async ({
      expect,
    }) => {
      const w = await declaring(await world());
      await set(w, "PUBLIC_URL", "https://example.test");
      await alepha
        .inject(TestRows)
        .artifacts.updateById(
          (await alepha.inject(TestRows).artifacts.findMany({}))[0]!.id,
          {
            manifest: JSON.stringify({
              secrets: [{ name: "PUBLIC_URL" }],
              variables: [],
            }),
          },
        );

      await set(w, "PUBLIC_URL", "https://other.example.test");

      const [row] = await alepha.inject(TestRows).secrets.findMany({});
      expect(row?.value).toBeUndefined();
      expect((await list(w)).items[0].kind).toBe("secret");
    });

    it("still seals a variable, so the deploy reads both kinds one way", async ({
      expect,
    }) => {
      const w = await declaring(await world());
      await set(w, "PUBLIC_URL", "https://example.test");

      const opened = await alepha.inject(AppSecretService).open(w.instance.id);

      expect(opened.PUBLIC_URL).toBe("https://example.test");
    });
  });

  /**
   * The .env import (#Q2468): every line is checked before anything is
   * written, so one refused name leaves the set as it was.
   */
  describe("importing several at once", () => {
    const importing = async (
      w: Awaited<ReturnType<typeof world>>,
      entries: Array<{ key: string; value: string }>,
    ) =>
      await alepha.inject(AppSecretController).importAppSecrets.fetch(
        {
          params: { projectId: w.project.id, instanceId: w.instance.id },
          body: { entries },
        },
        { user: w.user },
      );

    it("sets every entry, replacing what was there", async ({ expect }) => {
      const w = await world();
      await set(w, "EXISTING_KEY", "old-value-123456");

      const result = await importing(w, [
        { key: "EXISTING_KEY", value: "new-value-123456" },
        { key: "NEW_KEY", value: "another-value-1234" },
      ]);

      expect(result.data.items.map((it) => it.key)).toEqual([
        "EXISTING_KEY",
        "NEW_KEY",
      ]);
      const opened = await alepha.inject(AppSecretService).open(w.instance.id);
      expect(opened.EXISTING_KEY).toBe("new-value-123456");
    });

    it("writes nothing when one entry is refused", async ({ expect }) => {
      const w = await world();

      await expect(
        importing(w, [
          { key: "GOOD_KEY", value: "a-good-value-1234" },
          { key: "R2_BUCKET_NAME", value: "a-bucket-name" },
        ]),
      ).rejects.toThrow(/R2_BUCKET_NAME is set by the deploy/);
      expect((await list(w)).items).toHaveLength(0);
    });
  });

  describe("what is stored", () => {
    it("seals the value under its own label, never in cleartext", async ({
      expect,
    }) => {
      const w = await world();
      await set(w, "STRIPE_SECRET_KEY", "sk_live_abcdefghijkl");

      const [row] = await alepha.inject(TestRows).secrets.findMany({});
      expect(row.valueSealed).not.toContain("sk_live_abcdefghijkl");
      expect(row.keyVersion).toBe(CredentialSealService.KEY_VERSION);

      const seal = alepha.inject(CredentialSealService);
      // Opens under this quest's label...
      expect(
        await seal.open(
          row.valueSealed,
          CredentialSealService.APP_SECRETS_PURPOSE,
        ),
      ).toBe("sk_live_abcdefghijkl");
      // ...and not under the host's, which is the whole point of having two.
      await expect(
        seal.open(row.valueSealed, CredentialSealService.HOST_PURPOSE),
      ).rejects.toThrow();
    });

    it("replaces rather than duplicating when a name is set twice", async ({
      expect,
    }) => {
      const w = await world();
      await set(w, "TOKEN", "first-value-here");
      await set(w, "TOKEN", "second-value-here");

      const rows = await alepha.inject(TestRows).secrets.findMany({});
      expect(rows).toHaveLength(1);
      expect(
        await alepha
          .inject(CredentialSealService)
          .open(rows[0].valueSealed, CredentialSealService.APP_SECRETS_PURPOSE),
      ).toBe("second-value-here");
    });

    it("normalises the name, so a reserved one cannot arrive in lower case", async ({
      expect,
    }) => {
      const w = await world();

      await expect(set(w, "r2_bucket_name", "my-bucket")).rejects.toThrow(
        /set by the deploy, not here/,
      );
    });
  });

  describe("the derived names", () => {
    it.each(["R2_BUCKET_NAME"])(
      "refuses %s, naming why rather than storing it",
      async (key) => {
        // Folio #1209: the deploy provisions first and derives both from the
        // ids it just got, then regenerates the config. A value here would be
        // overwritten silently - or would win, and point a fresh deploy at
        // somebody else's database.
        const w = await world();

        await expect(set(w, key, "anything")).rejects.toThrow(
          /set by the deploy, not here/,
        );
      },
    );

    it("answers the refusal as a 400 on the body's key, for the form that shows it there", async ({
      expect,
    }) => {
      const w = await world();

      const error = await set(w, "R2_BUCKET_NAME", "anything").catch(
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).status).toBe(400);
      expect((error as ValidationError).data.part).toBe("body");
      expect((error as ValidationError).data.issues).toEqual([
        { path: "/key", message: expect.stringMatching(/set by the deploy/) },
      ]);
    });

    it("keeps the shared body schema's value limit the service's", () => {
      const max = AppSecretService.MAX_VALUE_LENGTH;
      const body = (length: number) => ({
        key: "A",
        value: "x".repeat(length),
      });

      expect(setAppSecretBodySchema.safeParse(body(max)).success).toBe(true);
      expect(setAppSecretBodySchema.safeParse(body(max + 1)).success).toBe(
        false,
      );
    });

    it("refuses a name that is not an environment variable at all", async ({
      expect,
    }) => {
      const w = await world();

      await expect(set(w, "not a key", "x")).rejects.toThrow(
        /is not an environment variable name/,
      );
    });
  });

  describe("SIGIL_CONFIG (#Q3103)", () => {
    /**
     * The app's own `$env` parse refuses a bad value at boot, after a deploy
     * that reported success. So the write refuses it first.
     */
    it("refuses a value that is not JSON", async ({ expect }) => {
      const w = await world();

      await expect(set(w, "SIGIL_CONFIG", "vitals=false")).rejects.toThrow(
        /SIGIL_CONFIG is not JSON/,
      );
    });

    it("refuses a value the app would refuse at boot, naming the field", async ({
      expect,
    }) => {
      const w = await world();

      await expect(
        set(w, "SIGIL_CONFIG", '{"feedbackButton":"top-middle"}'),
      ).rejects.toThrow(/refused by the app when it boots at feedbackButton/);
      await expect(set(w, "sigil_config", '{"vitals":"no"}')).rejects.toThrow(
        /at vitals/,
      );
      expect((await list(w)).items).toEqual([]);
    });

    it("stores a valid one, and lets through a field this Lore does not know", async ({
      expect,
    }) => {
      const w = await world();

      await set(w, "SIGIL_CONFIG", '{"vitals":false,"someNewerSwitch":true}');

      expect((await list(w)).items.map((item) => item.key)).toEqual([
        "SIGIL_CONFIG",
      ]);
    });

    it("is a variable with no build declaring it, so its switches read back", async ({
      expect,
    }) => {
      const w = await world();

      await set(w, "SIGIL_CONFIG", '{"vitals":false}');

      const [item] = (await list(w)).items;
      expect(item?.kind).toBe("variable");
      expect(item?.value).toBe('{"vitals":false}');
    });
  });

  describe("DATABASE_URL, a Postgres URL or nothing (#Q3509)", () => {
    const url = "postgresql://app:hunter2-secret@db.example.app:6543/app";

    it("takes a Postgres URL, seals it, and shows where it points, never the password", async ({
      expect,
    }) => {
      const w = await world();

      const written = (await set(w, "DATABASE_URL", url)).data;
      expect(written.value).toBeUndefined();
      expect(written.kind).toBe("secret");

      const listed = await list(w);
      expect(listed.database).toEqual({
        kind: "postgres",
        place: "db.example.app:6543/app",
      });
      expect(JSON.stringify(listed)).not.toContain("hunter2-secret");
      expect(listed.reserved).not.toContain("DATABASE_URL");

      const row = await alepha.inject(TestRows).secrets.findOne({
        where: { instanceId: { eq: w.instance.id } },
      });
      expect(row?.valueSealed).not.toContain("hunter2-secret");
      // The deploy opens it, to hand it to provisioning and migrations.
      expect(
        (await alepha.inject(AppSecretService).open(w.instance.id))
          .DATABASE_URL,
      ).toBe(url);
    });

    it.each(["d1://DB", "sqlite:///data/app.db", "./app.db"])(
      "refuses %s, saying a Postgres URL is the only value it takes",
      async (value) => {
        const w = await world();

        await expect(set(w, "DATABASE_URL", value)).rejects.toThrow(
          /takes a Postgres URL only/,
        );
        expect((await list(w)).items).toEqual([]);
      },
    );

    it("says D1 for a copy that names none", async ({ expect }) => {
      const w = await world();

      expect((await list(w)).database).toEqual({ kind: "d1" });
    });

    it("refuses a second copy on the same database, which would share its journal", async ({
      expect,
    }) => {
      const first = await world();
      await set(first, "DATABASE_URL", url);

      const second = await world();
      await expect(
        set(
          second,
          "DATABASE_URL",
          "postgres://other:pw@DB.example.app:6543/app",
        ),
      ).rejects.toThrow(/already runs on db\.example\.app:6543\/app/);
      // Another database on the same server is fine.
      await expect(
        set(
          second,
          "DATABASE_URL",
          "postgres://other:pw@db.example.app:6543/app2",
        ),
      ).resolves.toBeDefined();
    });
  });

  describe("the names Bay writes itself", () => {
    /**
     * Points the copy at a Bay host lent to its project.
     */
    const onBay = async (w: Awaited<ReturnType<typeof world>>) => {
      const rows = alepha.inject(TestRows);
      const host = await rows.hosts.create({
        ownerUserId: w.user.id,
        projectId: w.project.id,
        slug: `bay-${crypto.randomUUID().slice(0, 6)}`,
        type: "bay",
        deployAllowed: true,
      });
      await rows.grants.create({
        hostId: host.id,
        projectId: w.project.id,
      });
      await rows.instances.updateById(w.instance.id, { hostId: host.id });
    };

    it.each([
      "APP_SECRET",
      "APP_NAME",
      "S3_BUCKET_NAME",
      "data_dir",
      "DATABASE_URL",
    ])(
      "refuses %s on a copy that deploys to a Bay host, naming why",
      async (key) => {
        // Bay writes these into every instance itself and the secret pull
        // leaves them out, so a stored value would sit on the tab and never
        // reach the app. Refused while the operator can still read why.
        const w = await world();
        await onBay(w);

        await expect(set(w, key, "a-value-long-enough")).rejects.toThrow(
          /set by Bay, not here/,
        );
        expect((await list(w)).items).toEqual([]);
      },
    );

    it.each(["APP_SECRET", "APP_NAME"])(
      "refuses %s on a stack's app service, which runs on a Bay",
      async (key) => {
        // A member's host is its stack environment's, so the copy carries
        // none of its own. With Lore escrowing a Bay copy's key and handing
        // it to a rebuilt host, a value typed here would become that host's
        // key: refused, as on a copy deploying to a Bay host.
        const w = await world();
        const rows = alepha.inject(TestRows);
        const stack = await rows.stacks.create({
          projectId: w.project.id,
          name: "crm",
        });
        const env = await rows.stackEnvironments.create({
          stackId: stack.id,
          env: "production",
        });
        await rows.instances.updateById(w.instance.id, {
          stackEnvironmentId: env.id,
        });

        await expect(set(w, key, "a-value-long-enough")).rejects.toThrow(
          /set by Bay, not here/,
        );
        expect(
          await alepha.inject(AppSecretService).reservedKeys(w.instance.id),
        ).toContain(key);
      },
    );

    it("still takes APP_SECRET and APP_NAME on a copy with no Bay host", async ({
      expect,
    }) => {
      // ⚠️ Deliberately settable there: a copy replacing a live deployment has
      // to keep the APP_SECRET its sessions were signed with, and a first
      // Cloudflare deploy honours an operator's APP_NAME over its own.
      const w = await world();

      await set(w, "APP_SECRET", "a-value-long-enough");
      await set(w, "APP_NAME", "acme-my-app");

      expect((await list(w)).items.map((it) => it.key)).toEqual([
        "APP_NAME",
        "APP_SECRET",
      ]);
    });
  });

  describe("opening the set for a deploy", () => {
    it("hands back every value, and is the only thing that does", async ({
      expect,
    }) => {
      const w = await world();
      await set(w, "A_KEY", "value-one-here");
      await set(w, "B_KEY", "value-two-here");

      expect(await alepha.inject(AppSecretService).open(w.instance.id)).toEqual(
        {
          A_KEY: "value-one-here",
          B_KEY: "value-two-here",
        },
      );
    });

    it("refuses the whole deploy when a row cannot be opened", async ({
      expect,
    }) => {
      // ⚠️ A gap in the set is worse than no deploy: the app boots half
      // configured and fails as whatever that variable was holding together.
      // This is what a rotated APP_SECRET looks like from in here.
      const w = await world();
      await set(w, "A_KEY", "value-one-here");

      const [row] = await alepha.inject(TestRows).secrets.findMany({});
      await alepha
        .inject(TestRows)
        .secrets.updateById(row.id, { valueSealed: "00:00:deadbeef" });

      await expect(
        alepha.inject(AppSecretService).open(w.instance.id),
      ).rejects.toThrow(/could not be opened/);
    });
  });

  describe("the variable a deploy mints for itself", () => {
    /**
     * ⚠️ The refusal it exists to prevent lands AFTER D1 and R2 are
     * provisioned and the migrations are applied, so a copy nobody set one on
     * deployed "successfully" and then answered 500 from five layers away.
     */
    it("mints APP_SECRET for a copy that has none", async ({ expect }) => {
      const w = await world();
      const secrets = alepha.inject(AppSecretService);

      expect(await secrets.open(w.instance.id)).toEqual({});
      await secrets.ensureGenerated(w.instance.id);

      const set = await secrets.open(w.instance.id);
      expect(Object.keys(set)).toEqual(["APP_SECRET"]);
      expect(set.APP_SECRET!.length).toBe(AppSecretService.GENERATED_LENGTH);
    });

    /**
     * ⚠️ The property that makes it durable state rather than a derived value.
     * Regenerating it signs out every session and makes anything the app
     * sealed with it unreadable, so a second deploy must read the row rather
     * than mint beside it.
     */
    it("mints once and never again", async ({ expect }) => {
      const w = await world();
      const secrets = alepha.inject(AppSecretService);

      await secrets.ensureGenerated(w.instance.id);
      const first = (await secrets.open(w.instance.id)).APP_SECRET;
      await secrets.ensureGenerated(w.instance.id);
      await secrets.ensureGenerated(w.instance.id);

      expect((await secrets.open(w.instance.id)).APP_SECRET).toBe(first);
      const rows = await alepha
        .inject(TestRows)
        .secrets.findMany({ where: { key: { eq: "APP_SECRET" } } });
      expect(rows.length).toBe(1);
    });

    /**
     * ⚠️ A copy replacing an existing deployment has to keep the value whose
     * sessions and sealed data are already out there, so generation fills a
     * gap rather than owning the name.
     */
    it("leaves an operator's own value alone", async ({ expect }) => {
      const w = await world();
      const secrets = alepha.inject(AppSecretService);
      await set(w, "APP_SECRET", "the-one-already-in-production");

      await secrets.ensureGenerated(w.instance.id);

      expect((await secrets.open(w.instance.id)).APP_SECRET).toBe(
        "the-one-already-in-production",
      );
    });

    it("survives two deploys of one copy racing to mint it", async ({
      expect,
    }) => {
      // ⚠️ Both find nothing and both insert; the unique index fails the
      // loser, whose deploy must not die over a value the winner already
      // stored correctly for both.
      const w = await world();
      const secrets = alepha.inject(AppSecretService);

      await Promise.all([
        secrets.ensureGenerated(w.instance.id),
        secrets.ensureGenerated(w.instance.id),
      ]);

      const rows = await alepha
        .inject(TestRows)
        .secrets.findMany({ where: { key: { eq: "APP_SECRET" } } });
      expect(rows.length).toBe(1);
    });
  });

  describe("the name a deploy gives a copy that has none", () => {
    /**
     * Points the copy at a Cloudflare host and pushes a build whose bytes
     * are gone, so a run opens the secret set and then fails at the fetch:
     * as far as these cases need it to go.
     */
    const deployable = async (w: Awaited<ReturnType<typeof world>>) => {
      const rows = alepha.inject(TestRows);
      const host = await rows.hosts.create({
        ownerUserId: w.user.id,
        projectId: w.project.id,
        slug: `cf-${crypto.randomUUID().slice(0, 6)}`,
        type: "cloudflare",
        deployAllowed: true,
        accountId: "acct-1",
        credential: await alepha
          .inject(CredentialSealService)
          .seal("cf-token", CredentialSealService.HOST_PURPOSE),
        credentialKeyVersion: CredentialSealService.KEY_VERSION,
      });
      await rows.grants.create({
        hostId: host.id,
        projectId: w.project.id,
      });
      await rows.instances.updateById(w.instance.id, { hostId: host.id });
      await rows.artifacts.create({
        projectId: w.project.id,
        app: "my-app",
        tag: "latest",
        runtime: "workerd",
        sha256: "a".repeat(64),
        size: 10,
        fileId: crypto.randomUUID(),
      });
    };

    const deploy = async (w: Awaited<ReturnType<typeof world>>) => {
      const deploys = alepha.inject(DeployService);
      const queued = await deploys.queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "latest",
      });
      await deploys.run(queued).catch(() => undefined);
    };

    const opened = async (w: Awaited<ReturnType<typeof world>>) =>
      await alepha.inject(AppSecretService).open(w.instance.id);

    /**
     * No default sink in the reporting package (#Q4778): a copy enrolled
     * before it names none, and would go quiet from its next build. The
     * deploy fills this Lore's own origin in.
     */
    it("fills SIGIL_SINK into a copy that reports and names no sink", async ({
      expect,
    }) => {
      const w = await world();
      await deployable(w);
      await set(w, "SIGIL_KEY", "sg_demo_secret");

      await deploy(w);

      expect((await opened(w)).SIGIL_SINK).toBe("https://lore.example.test");
    });

    it("keeps a sink an operator set, and fills none into a copy that does not report", async ({
      expect,
    }) => {
      const kept = await world();
      await deployable(kept);
      await set(kept, "SIGIL_KEY", "sg_demo_secret");
      await set(kept, "SIGIL_SINK", "https://other.example.test");
      await deploy(kept);
      expect((await opened(kept)).SIGIL_SINK).toBe(
        "https://other.example.test",
      );

      const silent = await world();
      await deployable(silent);
      await deploy(silent);
      expect((await opened(silent)).SIGIL_SINK).toBeUndefined();
    });

    it("names it after its Worker", async ({ expect }) => {
      const w = await world();
      await deployable(w);

      await deploy(w);

      expect((await opened(w)).APP_NAME).toBe(
        `${w.project.slug}-my-app-east-preview`,
      );
    });

    it("leaves an operator's own value alone", async ({ expect }) => {
      const w = await world();
      await deployable(w);
      await set(w, "APP_NAME", "ACME");

      await deploy(w);

      expect((await opened(w)).APP_NAME).toBe("ACME");
    });

    it("is written once, however many first attempts it takes", async ({
      expect,
    }) => {
      const w = await world();
      await deployable(w);

      await deploy(w);
      await deploy(w);

      const rows = await alepha.inject(TestRows).secrets.findMany({
        where: { instanceId: { eq: w.instance.id }, key: { eq: "APP_NAME" } },
      });
      expect(rows.length).toBe(1);
    });

    /**
     * #Q2644: since Alepha 0.32.0 an unnamed copy is prefixed anyway, with its
     * build name, so a copy deployed before is named too. `APP_SECRET` is
     * asserted beside it to prove the step ran.
     */
    it("names a copy that was deployed before", async ({ expect }) => {
      const w = await world();
      await deployable(w);
      await alepha.inject(TestRows).deployments.create({
        projectId: w.project.id,
        instanceId: w.instance.id,
        app: "my-app",
        tag: "latest",
        sha256: "b".repeat(64),
        status: "succeeded",
      });
      await alepha.inject(TestRows).instances.updateById(w.instance.id, {
        resources: JSON.stringify({
          worker: `${w.project.slug}-my-app-east-preview`,
        }),
      });

      await deploy(w);

      const set = await opened(w);
      expect(set.APP_SECRET).toBeDefined();
      expect(set.APP_NAME).toBe(`${w.project.slug}-my-app-east-preview`);
    });
  });

  describe("the sigil a copy is given at creation", () => {
    /**
     * ⚠️ The whole reason this is one operation. `sigils` keeps a `tokenHash`
     * and a `tokenPrefix`, never the token, so Lore holds the plaintext for
     * the length of the mint and cannot produce it for anybody afterwards -
     * itself included. Minting and storing therefore cannot be two calls.
     */
    it("mints one and seals its key into the copy's environment", async ({
      expect,
    }) => {
      const w = await world();
      const apps = alepha.inject(AppService);

      const result = await apps.provisionSigil(w.instance, {
        createdBy: w.user.id,
      });

      expect(result.minted).toBe(true);
      const stored = await alepha.inject(AppSecretService).open(w.instance.id);
      expect(stored.SIGIL_KEY).toMatch(/^sg_/);
      // Always, with the key: there is no default sink (#Q4778).
      expect(stored.SIGIL_SINK).toBe("https://lore.example.test");
    });

    it("never puts the token in a response", async ({ expect }) => {
      // The value exists, and no read path answers it - the property the whole
      // of this file is about, held for a credential Lore minted itself. The
      // four-character prefix is the same mask every variable gets, and it is
      // what `sigils.tokenPrefix` already shows so a page can name a key.
      const w = await world();
      await alepha
        .inject(AppService)
        .provisionSigil(w.instance, { createdBy: w.user.id });

      const rows = (await list(w)).items;
      const row = rows.find(
        (it: { key: string }) => it.key === "SIGIL_KEY",
      ) as Record<string, unknown>;
      expect(row).toBeDefined();
      expect(row.value).toBeUndefined();
      expect(String(row.valuePrefix).length).toBe(
        AppSecretService.PREFIX_LENGTH,
      );

      const full = (await alepha.inject(AppSecretService).open(w.instance.id))
        .SIGIL_KEY as string;
      expect(JSON.stringify(row)).not.toContain(full);
    });

    /**
     * ⚠️ A `--sigil` left in a CI command must not fail every run after the
     * first, so a copy already carrying its key is answered rather than
     * refused - and no second credential is minted, which would split its
     * analytics history in two.
     */
    it("is a no-op for a copy already carrying its key", async ({ expect }) => {
      const w = await world();
      const apps = alepha.inject(AppService);
      await apps.provisionSigil(w.instance, { createdBy: w.user.id });
      const first = (await alepha.inject(AppSecretService).open(w.instance.id))
        .SIGIL_KEY;

      const again = await apps.provisionSigil(
        { ...w.instance, sigilId: "set" },
        { createdBy: w.user.id },
      );

      expect(again.minted).toBe(false);
      expect(
        (await alepha.inject(AppSecretService).open(w.instance.id)).SIGIL_KEY,
      ).toBe(first);
    });

    /**
     * ⚠️ The case that cannot be repaired, and must say so rather than
     * silently rotating: an app reporting happily with a key its operator
     * pasted would stop the moment a new one was minted underneath it.
     */
    it("refuses a copy whose sigil exists with no stored key", async ({
      expect,
    }) => {
      const w = await world();

      await expect(
        alepha.inject(AppService).provisionSigil(
          { ...w.instance, sigilId: "already" },
          {
            createdBy: w.user.id,
          },
        ),
      ).rejects.toThrow(/only a hash is kept/);
    });
  });

  describe("removing one", () => {
    it("removes it, and 404s a name that was never there", async ({
      expect,
    }) => {
      const w = await world();
      await set(w, "A_KEY", "value-one-here");

      await alepha.inject(AppSecretController).deleteAppSecret.fetch(
        {
          params: {
            projectId: w.project.id,
            instanceId: w.instance.id,
            key: "A_KEY",
          },
        },
        { user: w.user },
      );
      expect((await list(w)).items).toEqual([]);

      await expect(
        alepha.inject(AppSecretController).deleteAppSecret.fetch(
          {
            params: {
              projectId: w.project.id,
              instanceId: w.instance.id,
              key: "A_KEY",
            },
          },
          { user: w.user },
        ),
      ).rejects.toThrow(/No variable named/);
    });
  });

  describe("the deploy log", () => {
    it("carries no secret, on the path where a deploy fails", async ({
      expect,
    }) => {
      // ⚠️ The log is a `deployments` row every member of the project can
      // read, and a failure path writes more of it than a success does: the
      // fetch line, the error, and whatever the adapter said on the way down.
      // This drives a real run to a real failure with a real secret set and
      // reads the row back.
      const w = await world();
      const rows = alepha.inject(TestRows);
      const secret = "sk_live_donotleakthisvalue";
      await set(w, "STRIPE_SECRET_KEY", secret);

      const host = await rows.hosts.create({
        ownerUserId: w.user.id,
        projectId: w.project.id,
        slug: "an-account",
        type: "cloudflare",
        deployAllowed: true,
        accountId: "acct-1",
        credential: await alepha
          .inject(CredentialSealService)
          .seal("cf-token", CredentialSealService.HOST_PURPOSE),
        credentialKeyVersion: CredentialSealService.KEY_VERSION,
      });
      await rows.grants.create({
        hostId: host.id,
        projectId: w.project.id,
      });
      await rows.instances.updateById(w.instance.id, { hostId: host.id });

      await rows.artifacts.create({
        projectId: w.project.id,
        app: "my-app",
        tag: "latest",
        runtime: "workerd",
        sha256: "a".repeat(64),
        size: 10,
        // A file id nothing stored, so the run fails at the fetch - after the
        // gate has passed and after the secret set has been opened.
        fileId: crypto.randomUUID(),
      });

      const deploys = alepha.inject(DeployService);
      const queued = await deploys.queue({
        projectId: w.project.id,
        instanceId: w.instance.id,
        tag: "latest",
      });
      await expect(deploys.run(queued)).rejects.toThrow();

      const row = await rows.deployments.findById(queued.id);
      expect(row?.status).toBe("failed");
      // ⚠️ The log must be non-empty, or every assertion below passes for the
      // wrong reason. This is the line the runner writes after opening the
      // secret set and before failing on the bytes.
      expect(JSON.stringify(row?.log ?? [])).toContain("Fetching");
      expect(JSON.stringify(row?.log ?? [])).not.toContain(secret);
      expect(row?.error ?? "").not.toContain(secret);
      // ...and the key NAME is not a secret, so this is not asserting that
      // nothing about the environment is visible - only that no value is.
      expect(JSON.stringify(row)).not.toContain(secret);
    });
  });

  describe("the cross-project guard", () => {
    it("refuses an instance id from another project", async ({ expect }) => {
      // ⚠️ `$ownsProject` proves the caller owns `:projectId`; `:instanceId` is
      // a second, unrelated identifier from the same request. Without this
      // check an owner could read or write anybody's secret set by pairing
      // their own project id with somebody else's instance id.
      const mine = await world();
      const theirs = await world();

      await expect(
        alepha.inject(AppSecretController).listAppSecrets.fetch(
          {
            params: {
              projectId: mine.project.id,
              instanceId: theirs.instance.id,
            },
          },
          { user: mine.user },
        ),
      ).rejects.toThrow(/No such deployed copy/);
    });
  });
});
