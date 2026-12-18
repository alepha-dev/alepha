import { Alepha, AlephaError, RuntimeViolationRecorder, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $entity, $repository, AlephaOrm, db } from "alepha/orm";
import { $secure, AlephaSecurity, CryptoProvider } from "alepha/security";
import { $action, AlephaServer, ServerProvider } from "alepha/server";
import { AlephaServerAuth } from "alepha/server/auth";
import { AlephaServerLinks } from "alepha/server/links";
import { describe, it } from "vitest";

import { AlephaApiUsers } from "../index.ts";
import { $realm } from "../primitives/$realm.ts";
import { SessionService } from "../services/SessionService.ts";

const items = $entity({
  name: "refresh_open_write_items",
  schema: z.object({
    id: db.primaryKey(),
    name: z.text(),
  }),
});

describe("alepha/api/users - SessionService.refreshSession security.open-write (#Q5562)", () => {
  class App {
    realm = $realm({
      settings: {
        username: "required",
        verifyEmailRequired: false,
        adminEmails: ["promote-on-refresh@example.com"],
      },
    });

    repo = $repository(items);

    securedWrite = $action({
      method: "POST",
      path: "/items/secured",
      use: [$secure()],
      handler: async () => {
        await this.repo.create({ name: "secured" });
        return "ok";
      },
    });

    openWrite = $action({
      method: "POST",
      path: "/items/open",
      handler: async () => {
        await this.repo.create({ name: "open" });
        return "ok";
      },
    });

    securedRead = $action({
      method: "GET",
      path: "/items/read",
      use: [$secure()],
      schema: {
        response: z.array(items.schema),
      },
      handler: async () => {
        return this.repo.findMany();
      },
    });
  }

  const tokensCookie = (response: Response) => {
    const header = response.headers
      .getSetCookie()
      .find((it) => it.startsWith("app.tokens="));
    return header?.split(";")[0];
  };

  const boot = async () => {
    const alepha = Alepha.create({
      env: {
        DATABASE_URL: "sqlite://:memory:",
        SERVER_PORT: 0,
        LOG_LEVEL: "error",
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaServerLinks)
      .with(AlephaSecurity)
      .with(AlephaServerAuth)
      .with(AlephaApiUsers)
      .with(App);

    const app = alepha.inject(App);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const clock = alepha.inject(DateTimeProvider);
    const crypto = alepha.inject(CryptoProvider);
    const sessionService = alepha.inject(SessionService);
    await alepha.start();

    const host = alepha.inject(ServerProvider).hostname;

    const password = "RefreshPassword1!";
    const hashedPassword = await crypto.hashPassword(password);
    const user = await sessionService.users().create({
      username: "alice",
      email: "alice@example.com",
      emailVerified: true,
      roles: ["user"],
    });
    await sessionService.identities().create({
      provider: "credentials",
      providerUserId: "alice",
      userId: user.id,
      password: hashedPassword,
    });

    const loginRes = await fetch(`${host}/_auth/token?provider=credentials`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password }),
    });
    if (loginRes.status !== 200) {
      throw new AlephaError(`Login failed: ${loginRes.status}`);
    }
    const cookie = tokensCookie(loginRes);
    if (!cookie) {
      throw new AlephaError("Missing app.tokens cookie on login");
    }

    return {
      alepha,
      app,
      recorder,
      clock,
      sessionService,
      host,
      user,
      cookie,
    };
  };

  it("refreshes an expired access cookie on POST /api/_batch and direct POST with zero security.open-write violations", async ({
    expect,
  }) => {
    const { alepha, recorder, clock, sessionService, host, user, cookie } =
      await boot();
    try {
      const [initialSession] = await sessionService.sessions().findMany({
        where: { userId: { eq: user.id } },
      });
      expect(initialSession).toBeDefined();

      // Advance past the 15-minute access token TTL so server:request:before refreshes via SessionService.
      await clock.travel(16, "minutes");
      recorder.clear();

      const batchRes = await fetch(`${host}/api/_batch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin: host,
        },
        body: JSON.stringify([
          { action: "securedWrite" },
          { action: "securedRead" },
        ]),
      });
      expect(batchRes.status).toBe(200);
      const batchBody = (await batchRes.json()) as Array<{ status: number }>;
      expect(batchBody.map((it) => it.status)).toEqual([200, 200]);

      // Session refresh updated sessions.lastUsedAt with zero security.open-write violations.
      recorder.expectNone("security.open-write");
      const refreshedCookie = tokensCookie(batchRes);
      expect(refreshedCookie).toBeDefined();

      const [afterBatch] = await sessionService.sessions().findMany({
        where: { id: { eq: initialSession.id } },
      });
      expect(afterBatch.lastUsedAt).not.toBe(initialSession.lastUsedAt);

      // Direct secured POST with expired access cookie also refreshes cleanly.
      await clock.travel(16, "minutes");
      recorder.clear();

      const directRes = await fetch(`${host}/api/items/secured`, {
        method: "POST",
        headers: {
          cookie: refreshedCookie!,
          origin: host,
        },
      });
      expect(directRes.status).toBe(200);
      recorder.expectNone("security.open-write");

      const [afterDirect] = await sessionService.sessions().findMany({
        where: { id: { eq: initialSession.id } },
      });
      expect(afterDirect.lastUsedAt).not.toBe(afterBatch.lastUsedAt);
    } finally {
      await alepha.stop();
    }
  });

  it("never leaks the authorized overlay from cookie refresh into an unprotected downstream POST route", async ({
    expect,
  }) => {
    const { alepha, recorder, clock, host, cookie } = await boot();
    try {
      await clock.travel(16, "minutes");
      recorder.clear();

      const res = await fetch(`${host}/api/items/open`, {
        method: "POST",
        headers: {
          cookie,
          origin: host,
        },
      });
      expect(res.status).toBe(200);

      // The cookie refresh itself produced no violation, while the unprotected route write still triggers security.open-write.
      expect(recorder.expectOne("security.open-write")).toMatchObject({
        rule: "security.open-write",
        route: "/api/items/open",
        method: "POST",
        context: { op: "insert", table: "refresh_open_write_items" },
      });
    } finally {
      await alepha.stop();
    }
  });

  it("wraps session cleanup writes (disabled account) and admin role promotion during cookie refresh", async ({
    expect,
  }) => {
    const { alepha, recorder, clock, sessionService, host, user, cookie } =
      await boot();
    try {
      // Point user's email at the realm's adminEmails after login so refreshSession triggers ensureAdminRole (users update + audit write).
      await sessionService.users().updateById(user.id, {
        email: "promote-on-refresh@example.com",
      });

      await clock.travel(16, "minutes");
      recorder.clear();

      const promoteRes = await fetch(`${host}/api/_batch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin: host,
        },
        body: JSON.stringify([{ action: "securedRead" }]),
      });
      expect(promoteRes.status).toBe(200);
      recorder.expectNone("security.open-write");

      const updatedUser = await sessionService.users().getById(user.id);
      expect(updatedUser.roles).toContain("admin");
      const promotedCookie = tokensCookie(promoteRes)!;

      // Disabling the account causes refreshSession to delete the session row during server:request:before.
      await sessionService.users().updateById(user.id, { enabled: false });
      await clock.travel(16, "minutes");
      recorder.clear();

      const disabledRes = await fetch(`${host}/api/_batch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: promotedCookie,
          origin: host,
        },
        body: JSON.stringify([{ action: "securedWrite" }]),
      });
      expect(disabledRes.status).toBe(200);
      const disabledBody = (await disabledRes.json()) as Array<{
        status: number;
      }>;
      expect(disabledBody[0].status).toBe(401);
      recorder.expectNone("security.open-write");

      const remainingSessions = await sessionService.sessions().findMany({
        where: { userId: { eq: user.id } },
      });
      expect(remainingSessions).toHaveLength(0);
    } finally {
      await alepha.stop();
    }
  });

  it("wraps expired session deletion during cookie refresh on POST /api/_batch", async ({
    expect,
  }) => {
    const { alepha, recorder, clock, sessionService, host, user, cookie } =
      await boot();
    try {
      // Advance past the 30-day refresh token expiration so refreshSession deletes the expired session row.
      await clock.travel(31, "days");
      recorder.clear();

      const res = await fetch(`${host}/api/_batch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          origin: host,
        },
        body: JSON.stringify([{ action: "securedWrite" }]),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Array<{ status: number }>;
      expect(body[0].status).toBe(401);
      recorder.expectNone("security.open-write");

      const remainingSessions = await sessionService.sessions().findMany({
        where: { userId: { eq: user.id } },
      });
      expect(remainingSessions).toHaveLength(0);
    } finally {
      await alepha.stop();
    }
  });
});
