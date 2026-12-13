import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";
import { AccountService } from "../src/api/services/AccountService.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

const GOOD = "sk-ant-api03-good-0123456789abcdef";
const BAD = "sk-ant-api03-bad-0123456789abcdef";
const OAUTH = "sk-ant-oat01-subscription-0123456789";

/**
 * A fake of Anthropic's `GET /v1/models`: 200 for {@link GOOD}, a 401 with
 * Anthropic's error envelope for anything else. Records every key it saw.
 */
const fakeAnthropic = async () => {
  const seen: Array<{ key?: string; version?: string; path?: string }> = [];
  const server: Server = createServer((req, res) => {
    const key = req.headers["x-api-key"] as string | undefined;
    seen.push({
      key,
      version: req.headers["anthropic-version"] as string | undefined,
      path: req.url,
    });
    res.setHeader("content-type", "application/json");
    if (key === GOOD) {
      res.statusCode = 200;
      res.end(JSON.stringify({ data: [], has_more: false }));
      return;
    }
    res.statusCode = 401;
    res.end(
      JSON.stringify({
        type: "error",
        error: { type: "authentication_error", message: "invalid x-api-key" },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

const started: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const stop of started.splice(0).toReversed()) {
    await stop().catch(() => {});
  }
});

const setup = async (url: string) => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-claude-key-spec",
      LORE_ANTHROPIC_API_URL: url,
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreCoreApi);
  alepha.inject(CoreTestEntities);
  await alepha.start();
  started.push(() => alepha.stop());
  const row = await CoreTestEntities.of(alepha).users.create({});
  const me = { id: row.id, roles: ["user"] } as UserAccountToken;
  const home = await createTestProject(alepha, { createdBy: me.id });
  const service = alepha.inject(AccountService);
  let named = 0;
  const create = (secret: string, kind = "api_key") =>
    service.create(
      home.id,
      {
        name: `claude-${++named}`,
        provider: "claude",
        config: { kind },
        secret,
      },
      me,
    );
  return { alepha, me, home, service, create };
};

/**
 * A `claude` API key is checked with Anthropic (#Q5116): added, rotated or
 * verified again, a key Anthropic refuses reads `invalid` with its message,
 * a key it accepts `active`, and a check that never got an answer
 * `inconclusive`. A subscription token is never sent.
 */
describe("claude API key verification", () => {
  it("reads a key Anthropic accepts as active, and one it refuses (401) as invalid with its message", async ({
    expect,
  }) => {
    const anthropic = await fakeAnthropic();
    started.push(anthropic.close);
    const w = await setup(anthropic.url);

    const good = await w.create(GOOD);
    expect(good.status).toBe("active");
    expect(good.lastVerifiedAt).toBeDefined();

    const bad = await w.create(BAD);
    expect(bad.status).toBe("invalid");
    expect(bad.statusMessage).toBe(
      "Anthropic refused this key: invalid x-api-key",
    );

    expect(anthropic.seen).toEqual([
      { key: GOOD, version: "2023-06-01", path: "/v1/models?limit=1" },
      { key: BAD, version: "2023-06-01", path: "/v1/models?limit=1" },
    ]);

    // Rotating the refused key to a good one checks the new one.
    const rotated = await w.service.rotate(w.home.id, bad.id, GOOD, w.me);
    expect(rotated.status).toBe("active");
    expect(rotated.statusMessage).toBeUndefined();

    // Verifying again asks Anthropic again.
    const again = await w.service.verify(w.home.id, good.id);
    expect(again.status).toBe("active");
    expect(anthropic.seen).toHaveLength(4);
  });

  it("reads a check that got no answer as inconclusive", async ({ expect }) => {
    // A server started and closed: its port refuses the connection.
    const gone = await fakeAnthropic();
    await gone.close();
    const w = await setup(gone.url);

    const account = await w.create(GOOD);
    expect(account.status).toBe("inconclusive");
    expect(account.statusMessage).toBe(
      "Anthropic could not be reached to check this key",
    );
  });

  it("never sends a subscription token, and leaves it active", async ({
    expect,
  }) => {
    const anthropic = await fakeAnthropic();
    started.push(anthropic.close);
    const w = await setup(anthropic.url);

    const account = await w.create(OAUTH, "subscription");
    expect(account.status).toBe("active");
    const again = await w.service.verify(w.home.id, account.id);
    expect(again.status).toBe("active");
    expect(anthropic.seen).toEqual([]);
  });

  it("clears the invalid of a subscription token first saved as an API key once its kind is fixed", async ({
    expect,
  }) => {
    const anthropic = await fakeAnthropic();
    started.push(anthropic.close);
    const w = await setup(anthropic.url);

    const mistyped = await w.create(OAUTH);
    expect(mistyped.status).toBe("invalid");

    const fixed = await w.service.update(
      w.home.id,
      mistyped.id,
      { config: { kind: "subscription" } },
      w.me,
    );
    expect(fixed.status).toBe("active");
    expect(fixed.statusMessage).toBeUndefined();
    expect(anthropic.seen).toHaveLength(1);
  });
});
