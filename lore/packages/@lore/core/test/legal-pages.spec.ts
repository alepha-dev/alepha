import { LegalController, LegalPages } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";

/**
 * The instance's legal pages (#Q5022): written by the admin in the
 * `lore.legal` parameter, read by anybody, and absent while empty.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreCoreApi);
  await alepha.start();

  const legal = alepha.inject(LegalController);
  const pages = alepha.inject(LegalPages);

  // No `user`: a visitor without an account reads these pages.
  const published = async () => (await legal.getLegalPages.fetch({})).data;
  const read = (page: "notice" | "privacy" | "terms") =>
    legal.getLegalPage.fetch({ params: { page } });

  return { alepha, pages, published, read };
};

describe("the legal pages", () => {
  it("publishes nothing while the parameter is empty", async ({ expect }) => {
    const ctx = await setup();

    expect(await ctx.published()).toEqual({
      notice: false,
      privacy: false,
      terms: false,
    });
    for (const page of ["notice", "privacy", "terms"] as const) {
      await expect(ctx.read(page)).rejects.toMatchObject({ status: 404 });
    }
  });

  it("publishes each page once the admin writes it, to a visitor without an account", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.pages.legal.set({ terms: "# Terms\n\nBe kind." });

    expect(await ctx.published()).toEqual({
      notice: false,
      privacy: false,
      terms: true,
    });
    expect((await ctx.read("terms")).data).toEqual({
      content: "# Terms\n\nBe kind.",
    });
    await expect(ctx.read("privacy")).rejects.toMatchObject({ status: 404 });

    await ctx.pages.legal.set({
      notice: "Published by Acme.",
      privacy: "We keep your email.",
      terms: "# Terms",
    });
    expect(await ctx.published()).toEqual({
      notice: true,
      privacy: true,
      terms: true,
    });
    expect((await ctx.read("notice")).data.content).toBe("Published by Acme.");
  });

  it("treats a page of blank text as empty", async ({ expect }) => {
    const ctx = await setup();
    await ctx.pages.legal.set({ privacy: "   \n  " });

    expect((await ctx.published()).privacy).toBe(false);
    await expect(ctx.read("privacy")).rejects.toMatchObject({ status: 404 });
  });
});
