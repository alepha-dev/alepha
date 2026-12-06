import { ProjectController } from "@lore/core/api";
import { Alepha } from "alepha";
import {
  AlephaApiUsers,
  RealmProvider,
  RegistrationService,
  SessionService,
  UserService,
} from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, SecurityProvider } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";

/**
 * Lore's roles (#Q4775, folio #F1580): every new account is a `guest`, which
 * creates no project and has no assistant; an admin promotes it to `user`.
 *
 * `guest` is the realm's DEFAULT role, added to every token, and Lore stores
 * no role on a new account (`defaultRoles: []`, code only since #Q4782). So
 * each path that creates an account is checked for what it stores, and the
 * token built from it for what it may do.
 *
 * Pinned `DATABASE_URL` like every other lore spec: the ROOT vitest config
 * points it at Postgres, which this app's SQLite provider rejects.
 */
const boot = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:", SERVER_PORT: 0 },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreCoreApi);
  await alepha.start();

  const users = alepha.inject(UserService);
  const security = alepha.inject(SecurityProvider);
  const projects = alepha.inject(ProjectController);
  // The first account of a self-hosted instance becomes its administrator
  // (`bootstrapFirstUser`): taken here, so every account below is a newcomer.
  await users.createUser({ email: "owner@example.com", roles: ["admin"] });

  /** The token a session of this account would carry. */
  const tokenOf = (account: { id: string; roles?: string[] | null }) =>
    security.createUser({ id: account.id, roles: account.roles ?? [] });

  const createProject = (
    user: { id: string; roles?: string[] },
    title: string,
  ) => projects.createProject.fetch({ body: { title } }, { user });

  const overview = async (user: { id: string; roles?: string[] }) =>
    (await projects.getHomeOverview.fetch({}, { user })).data;

  return { alepha, users, security, tokenOf, createProject, overview };
};

describe("Lore roles: guest by default", () => {
  it("declares admin, guest (default) and user (not default)", async ({
    expect,
  }) => {
    const { alepha, security } = await boot();
    const roles = security.getRoles(
      alepha.inject(RealmProvider).getRealm().name,
    );
    expect(roles.map((role) => [role.name, role.default === true])).toEqual([
      ["admin", false],
      ["guest", true],
      ["user", false],
    ]);
    for (const role of roles) expect(role.description).toBeTruthy();

    expect(security.can("guest", "project:create")).toBe(false);
    expect(security.can("guest", "ai:chat")).toBe(false);
    expect(security.can("guest", "admin:user:read")).toBe(false);
    expect(security.can("guest", "project:read")).toBe(true);
    expect(security.can("user", "project:create")).toBe(true);
    expect(security.can("user", "ai:chat")).toBe(true);
    expect(security.can("user", "admin:user:read")).toBe(false);
    expect(security.can("admin", "project:create")).toBe(true);
    await alepha.stop();
  });

  it("stores no role on an account created by password registration, and its token is a guest's", async ({
    expect,
  }) => {
    const { alepha, users, tokenOf } = await boot();
    const registration = alepha.inject(RegistrationService);
    const intent = await registration.createRegistrationIntent({
      email: "newcomer@example.com",
      password: "SecurePassword123!",
    });
    const account = await registration.completeRegistration({
      intentId: intent.intentId,
    });
    expect(account.roles).toEqual([]);
    const stored = await users.users().getById(account.id);
    expect(stored.roles).toEqual([]);
    expect(tokenOf(stored).roles).toEqual(["guest"]);
    await alepha.stop();
  });

  it("stores no role on an account created by an OAuth first login or an email code", async ({
    expect,
  }) => {
    const { alepha, tokenOf } = await boot();
    // The one writer both paths share (`SessionService.createAccount`).
    const account = await alepha
      .inject(SessionService)
      .createAccount({ email: "oauth@example.com", emailVerified: true });
    expect(account.roles).toEqual([]);
    expect(tokenOf(account).roles).toEqual(["guest"]);
    await alepha.stop();
  });

  it("stores no role on an account an admin or an invitation creates with no roles", async ({
    expect,
  }) => {
    const { alepha, users, tokenOf } = await boot();
    const account = await users.createUser({ email: "invited@example.com" });
    expect(account.roles).toEqual([]);
    expect(tokenOf(account).roles).toEqual(["guest"]);
    await alepha.stop();
  });

  it("refuses a guest project creation, and the overview says why; a user and an admin may create", async ({
    expect,
  }) => {
    const { alepha, users, tokenOf, createProject, overview } = await boot();

    const guest = tokenOf(
      await users.createUser({ email: "guest@example.com" }),
    );
    await expect(createProject(guest, "Refused")).rejects.toMatchObject({
      status: 403,
    });
    const refused = await overview(guest);
    expect(refused.canCreate).toBe(false);
    expect(refused.createRefusal).toBe("permission");

    // Promoted: `user` stored beside the default role.
    const promoted = tokenOf(
      await users.createUser({
        email: "promoted@example.com",
        roles: ["user"],
      }),
    );
    expect(promoted.roles).toEqual(["user", "guest"]);
    const created = await createProject(promoted, "Allowed");
    expect(created.data.id).toBeDefined();
    const allowed = await overview(promoted);
    expect(allowed.canCreate).toBe(true);
    expect(allowed.createRefusal).toBeUndefined();

    const admin = tokenOf(
      await users.createUser({ email: "admin@example.com", roles: ["admin"] }),
    );
    expect((await createProject(admin, "Admin project")).data.id).toBeDefined();
    await alepha.stop();
  });
});
