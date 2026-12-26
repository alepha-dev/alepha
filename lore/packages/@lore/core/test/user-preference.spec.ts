import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { UserPreferenceController } from "../src/api/controllers/UserPreferenceController.ts";
import { userPreferences } from "../src/api/entities/userPreferences.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import type { UserPreferenceChange } from "../src/api/schemas/userPreferenceChangeSchema.ts";
import { USER_PREFERENCE_MAX_BYTES } from "../src/api/schemas/userPreferenceSchema.ts";
import { CoreTestEntities } from "../src/testing/index.ts";

class PreferenceEntities extends CoreTestEntities {
  preferences = $repository(userPreferences);
}

interface Ctx {
  alepha: Alepha;
  repos: PreferenceEntities;
  api: UserPreferenceController;
  me: UserAccountToken;
  other: UserAccountToken;
}

const setup = async (): Promise<Ctx> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreCoreApi);
  const repos = alepha.inject(PreferenceEntities);
  await alepha.start();
  const me = await repos.users.create({});
  const other = await repos.users.create({});
  return {
    alepha,
    repos,
    api: alepha.inject(UserPreferenceController),
    me: { id: me.id, roles: ["user"] },
    other: { id: other.id, roles: ["user"] },
  };
};

/**
 * The caller's preferences on the server (#Q4417): what a DataTable
 * remembers, per user and key, so it follows them to another device.
 */
describe("UserPreferenceController", () => {
  let ctx: Ctx;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const key = "lor.board.12";

  it("reads null for a key never written, then what was written", async ({
    expect,
  }) => {
    const before = await ctx.api.getMyPreference(
      { params: { key } },
      { user: ctx.me },
    );
    expect(before).toEqual({ key, value: null });

    const value = {
      filters: { status: ["todo"] },
      sort: { field: "rank", direction: "asc" },
    };
    const saved = await ctx.api.changeMyPreference(
      { params: { key }, body: { set: value } },
      { user: ctx.me },
    );
    expect(saved).toEqual({ key, value });

    const after = await ctx.api.getMyPreference(
      { params: { key } },
      { user: ctx.me },
    );
    expect(after.value).toEqual(value);
  });

  it("replaces a field on a second write, on one row", async ({ expect }) => {
    await ctx.api.changeMyPreference(
      { params: { key }, body: { set: { size: 20 } } },
      { user: ctx.me },
    );
    await ctx.api.changeMyPreference(
      { params: { key }, body: { set: { size: 50 } } },
      { user: ctx.me },
    );
    const read = await ctx.api.getMyPreference(
      { params: { key } },
      { user: ctx.me },
    );
    expect(read.value).toEqual({ size: 50 });
    expect(await ctx.repos.preferences.count()).toBe(1);
  });

  describe("two tabs with the same table open (#Q6381)", () => {
    const mine = { name: "Mine", values: { assignee: "me" } };
    const late = { name: "Late", values: { status: ["todo"] } };

    const change = (body: UserPreferenceChange) =>
      ctx.api.changeMyPreference({ params: { key }, body }, { user: ctx.me });

    const read = async () =>
      (await ctx.api.getMyPreference({ params: { key } }, { user: ctx.me }))
        .value;

    it("keeps a set one tab saved when the other changes a filter, the sort or a column", async ({
      expect,
    }) => {
      await change({ entries: { savedFilters: { set: [mine] } } });
      await change({ set: { filters: { status: ["todo"] } } });
      await change({ set: { sort: { field: "rank", direction: "asc" } } });
      await change({ set: { columns: ["title"] } });
      await change({ unset: ["columns"] });
      expect(await read()).toEqual({
        savedFilters: [mine],
        filters: { status: ["todo"] },
        sort: { field: "rank", direction: "asc" },
      });
    });

    it("keeps the set of each, and never brings a removed one back", async ({
      expect,
    }) => {
      await change({ entries: { savedFilters: { set: [mine] } } });
      await change({ entries: { savedFilters: { set: [late] } } });
      expect(await read()).toEqual({ savedFilters: [mine, late] });

      await change({ entries: { savedFilters: { remove: ["Mine"] } } });
      await change({ entries: { savedFilters: { set: [late] } } });
      expect(await read()).toEqual({ savedFilters: [late] });

      await change({ entries: { savedFilters: { remove: ["Late"] } } });
      expect(await read()).toEqual({});
    });

    it("loses none of several changes made at once, the first write included", async ({
      expect,
    }) => {
      await Promise.all([
        change({ entries: { savedFilters: { set: [mine] } } }),
        change({ entries: { savedFilters: { set: [late] } } }),
        change({ set: { size: 50 } }),
      ]);
      const value = await read();
      expect(value?.size).toBe(50);
      expect(value?.savedFilters).toHaveLength(2);
      expect(await ctx.repos.preferences.count()).toBe(1);
    });

    it("refuses a change that takes the whole value past the size cap", async ({
      expect,
    }) => {
      const half = "x".repeat(USER_PREFERENCE_MAX_BYTES / 2);
      await change({ set: { one: half } });
      await expect(change({ set: { two: half } })).rejects.toThrow("at most");
      expect(await read()).toEqual({ one: half });
    });
  });

  it("keeps an emptied value as written, not as never written", async ({
    expect,
  }) => {
    await ctx.api.changeMyPreference(
      { params: { key }, body: { unset: ["size"] } },
      { user: ctx.me },
    );
    const read = await ctx.api.getMyPreference(
      { params: { key } },
      { user: ctx.me },
    );
    expect(read.value).toEqual({});
  });

  it("scopes every key to the caller", async ({ expect }) => {
    await ctx.api.changeMyPreference(
      { params: { key }, body: { set: { size: 50 } } },
      { user: ctx.me },
    );
    const theirs = await ctx.api.getMyPreference(
      { params: { key } },
      { user: ctx.other },
    );
    expect(theirs.value).toBeNull();
  });

  it("refuses a value past the size cap", async ({ expect }) => {
    await expect(
      ctx.api.changeMyPreference(
        {
          params: { key },
          body: { set: { blob: "x".repeat(USER_PREFERENCE_MAX_BYTES) } },
        },
        { user: ctx.me },
      ),
    ).rejects.toThrow("at most");
  });

  it("refuses a key outside the pattern", async ({ expect }) => {
    await expect(
      ctx.api.getMyPreference(
        { params: { key: "has space" } },
        { user: ctx.me },
      ),
    ).rejects.toThrow();
  });

  it("deletes the preferences with the account", async ({ expect }) => {
    await ctx.api.changeMyPreference(
      { params: { key }, body: { set: { size: 50 } } },
      { user: ctx.me },
    );
    await ctx.repos.users.deleteById(ctx.me.id);
    expect(await ctx.repos.preferences.count()).toBe(0);
  });
});
