import {
  $inject,
  Alepha,
  createMiddleware,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import {
  $entity,
  $repository,
  AlephaOrm,
  DatabaseProvider,
  db,
  ormRulesOptions,
} from "alepha/orm";
import {
  $basicAuth,
  $issuer,
  $secure,
  AlephaSecurity,
  withAuthorizedContext,
} from "alepha/security";
import { $action, AlephaServer, ServerProvider } from "alepha/server";
import { AlephaServerLinks } from "alepha/server/links";
import { describe, it } from "vitest";

const items = $entity({
  name: "open_write_items",
  schema: z.object({
    id: db.primaryKey(),
    name: z.text(),
  }),
});

const $customTokenAuth = () =>
  createMiddleware({
    name: "$customTokenAuth",
    handler: ({ alepha, next }) => {
      return async (...args: any[]) => {
        return withAuthorizedContext(alepha, () => next(...args));
      };
    },
  });

describe("security.open-write runtime rule (#Q5382)", () => {
  class App {
    issuer = $issuer({
      secret: "test-secret-for-open-write",
      roles: [{ name: "user", permissions: [{ name: "*" }] }],
    });

    repo = $repository(items);
    database = $inject(DatabaseProvider);

    unsecured = $action({
      method: "POST",
      path: "/items/open",
      handler: async () => {
        await this.repo.create({ name: "open" });
        return "ok";
      },
    });

    secured = $action({
      method: "POST",
      path: "/items/secured",
      use: [$secure()],
      handler: async () => {
        await this.repo.create({ name: "secured" });
        return "ok";
      },
    });

    basic = $action({
      method: "POST",
      path: "/items/basic",
      use: [$basicAuth({ username: "admin", password: "secret" })],
      handler: async () => {
        await this.repo.create({ name: "basic" });
        return "ok";
      },
    });

    customAuth = $action({
      method: "POST",
      path: "/items/custom-auth",
      use: [$customTokenAuth()],
      handler: async () => {
        await this.repo.create({ name: "custom" });
        return "ok";
      },
    });

    batchWrite = $action({
      method: "POST",
      path: "/items/atomic-batch",
      handler: async () => {
        await this.database.atomicBatch([
          this.repo.insertStatement({ name: "batched" }, { events: false }),
        ]);
        return "ok";
      },
    });

    optedOut = $action({
      method: "POST",
      path: "/items/public-opt-out",
      rules: {
        "security.open-write": {
          enabled: false,
          reason: "public webhook verified by HMAC in handler",
        },
      },
      handler: async () => {
        await this.repo.create({ name: "public" });
        return "ok";
      },
    });

    silentWrite = $action({
      method: "POST",
      path: "/items/silent",
      silent: true,
      handler: async () => {
        await this.repo.create({ name: "silent" });
        return "ok";
      },
    });

    getWrite = $action({
      method: "GET",
      path: "/items/get-touch",
      handler: async () => {
        await this.repo.create({ name: "get-touch" });
        return "ok";
      },
    });
  }

  const boot = async (disableOrmPerfRules = false) => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:", SERVER_PORT: 0 },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaServerLinks)
      .with(AlephaSecurity)
      .with(App);

    if (disableOrmPerfRules) {
      alepha.store.mut(ormRulesOptions, (current) => ({
        ...current,
        "db.slow-query": { ...current["db.slow-query"], enabled: false },
        "db.too-many-queries": {
          ...current["db.too-many-queries"],
          enabled: false,
        },
        "db.repeated-query": {
          ...current["db.repeated-query"],
          enabled: false,
        },
        "db.unbounded-read": {
          ...current["db.unbounded-read"],
          enabled: false,
        },
      }));
    }

    const app = alepha.inject(App);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    const { access_token: token } = await app.issuer.createToken({
      id: "u1",
      name: "Alice",
      roles: ["user"],
    });
    const host = alepha.inject(ServerProvider).hostname;
    return { alepha, app, recorder, token, host };
  };

  it("flags unsecured POST writes even with a valid Bearer token or with ORM perf rules disabled, and passes $secure/$basicAuth/customAuth/opt-out/silent/GET", async ({
    expect,
  }) => {
    const { alepha, recorder, token, host } = await boot(true);
    try {
      // Unsecured POST with a valid user token: `request.user` is NOT proof of auth!
      const openRes = await fetch(`${host}/api/items/open`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(openRes.status).toBe(200);
      expect(recorder.expectOne("security.open-write")).toMatchObject({
        rule: "security.open-write",
        route: "/api/items/open",
        method: "POST",
        measured: 1,
        limit: 0,
        context: { op: "insert", table: "open_write_items" },
      });

      // $secure POST -> clean
      recorder.clear();
      const securedRes = await fetch(`${host}/api/items/secured`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(securedRes.status).toBe(200);
      recorder.expectNone("security.open-write");

      // $basicAuth POST -> clean
      const basicRes = await fetch(`${host}/api/items/basic`, {
        method: "POST",
        headers: { authorization: `Basic ${btoa("admin:secret")}` },
      });
      expect(basicRes.status).toBe(200);
      recorder.expectNone("security.open-write");

      // Custom auth middleware using withAuthorizedContext -> clean
      const customRes = await fetch(`${host}/api/items/custom-auth`, {
        method: "POST",
      });
      expect(customRes.status).toBe(200);
      recorder.expectNone("security.open-write");

      // Opted-out public write -> clean
      const optRes = await fetch(`${host}/api/items/public-opt-out`, {
        method: "POST",
      });
      expect(optRes.status).toBe(200);
      recorder.expectNone("security.open-write");

      // Silent route -> clean
      const silentRes = await fetch(`${host}/api/items/silent`, {
        method: "POST",
      });
      expect(silentRes.status).toBe(200);
      recorder.expectNone("security.open-write");

      // GET route -> clean
      const getRes = await fetch(`${host}/api/items/get-touch`);
      expect(getRes.status).toBe(200);
      recorder.expectNone("security.open-write");

      // atomicBatch repository write on unsecured POST -> flagged
      recorder.clear();
      const batchWriteRes = await fetch(`${host}/api/items/atomic-batch`, {
        method: "POST",
      });
      expect(batchWriteRes.status).toBe(200);
      expect(recorder.expectOne("security.open-write")).toMatchObject({
        rule: "security.open-write",
        route: "/api/items/atomic-batch",
        method: "POST",
        context: { op: "insert", table: "open_write_items" },
      });
    } finally {
      await alepha.stop();
    }
  });

  it("isolates mixed secured, unsecured, and silent sub-actions inside POST /api/_batch", async ({
    expect,
  }) => {
    const { alepha, recorder, token, host } = await boot(false);
    try {
      const res = await fetch(`${host}/api/_batch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify([
          { action: "secured" },
          { action: "unsecured" },
          { action: "silentWrite" },
        ]),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Array<{ status: number }>;
      expect(body.map((it) => it.status)).toEqual([200, 200, 200]);

      // Only the unsecured sub-action is flagged, attributed to its own route.
      const violation = recorder.expectOne("security.open-write");
      expect(violation).toMatchObject({
        rule: "security.open-write",
        route: "/api/items/open",
        method: "POST",
        context: { op: "insert", table: "open_write_items" },
      });
    } finally {
      await alepha.stop();
    }
  });
});
