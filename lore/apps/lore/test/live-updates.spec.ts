import { OtaAdminController } from "@alepha/capacitor/ota-api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, SecurityProvider } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { LoreOtaApi, LoreOtaTables } from "../src/native/LoreOtaApi.ts";
import { bootLore } from "./fixtures/bootLore.ts";

/**
 * The mobile app's live updates (#Q6174): served only by an instance that set
 * `OTA_DOWNLOAD_SECRET`, and an administrator's alone. What they publish runs
 * on every phone, and their permissions are not under `admin:`, so nothing
 * else says that an ordinary account has none of them.
 */
describe("the mobile app's live updates", () => {
  let alepha: Alepha;

  const boot = async (env: Record<string, string> = {}) => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        ...env,
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    alepha.with(LoreOtaApi);
    await alepha.start();
  };

  const check = async () => {
    const response = await fetch(
      `${alepha.inject(ServerProvider).hostname}/ota/updates`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    );
    return response.status;
  };

  afterEach(async () => {
    await alepha.stop();
  });

  it("answers nothing without the secret, and has its tables all the same", async ({
    expect,
  }) => {
    await boot();

    expect(await check()).toBe(404);
    expect(alepha.has(OtaAdminController)).toBe(false);
    expect(await alepha.inject(LoreOtaTables).apps.count()).toBe(0);
  });

  it("answers once the secret is set", async ({ expect }) => {
    await boot({ OTA_DOWNLOAD_SECRET: "a-secret-for-this-spec" });

    expect(await check()).not.toBe(404);
    expect(alepha.has(OtaAdminController)).toBe(true);
  });

  it("is an administrator's, never an ordinary account's", async ({
    expect,
  }) => {
    await boot({ OTA_DOWNLOAD_SECRET: "a-secret-for-this-spec" });
    const security = alepha.inject(SecurityProvider);
    const allowed = (role: string) =>
      ["ota:read", "ota:manage", "ota:release"].filter(
        (it) => security.checkPermission(it, role).isAuthorized,
      );

    expect(allowed("admin")).toEqual(["ota:read", "ota:manage", "ota:release"]);
    expect(allowed("user")).toEqual([]);
  });
});
