import { Alepha, z } from "alepha";
import {
  $analytics,
  AdminAnalyticsTabController,
  AlephaApiAnalyticsTabs,
  AnalyticsTabService,
} from "alepha/api/analytics";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { $role, AlephaSecurity, type UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError, NotFoundError } from "alepha/server";
import { describe, it } from "vitest";

class Roles {
  reader = $role({
    name: "reader",
    permissions: [{ name: "admin:analytics:read" }],
  });
  writer = $role({
    name: "writer",
    permissions: [
      { name: "admin:analytics:read" },
      { name: "admin:analytics:write" },
    ],
  });
}

class Datasets {
  orders = $analytics({
    name: "orders",
    index: "shop",
    dimensions: z.object({ shop: z.text(), page: z.text() }),
    measures: z.object({ count: z.integer() }),
    slots: { dimensions: ["shop", "page"], measures: ["count"] },
    view: {
      title: "Orders",
      metrics: { orders: { label: "Orders", value: "count" } },
      dimensions: { shop: { label: "Shop" } },
    },
  });
  hidden = $analytics({
    name: "hidden",
    index: "shop",
    dimensions: z.object({ shop: z.text() }),
    measures: z.object({ count: z.integer() }),
    slots: { dimensions: ["shop"], measures: ["count"] },
    view: false,
  });
}

const user = (role: string): { user: UserAccountToken } => ({
  user: {
    id: "00000000-0000-4000-8000-00000000abcd",
    realm: "default",
    roles: [role],
  },
});
const reader = user("reader");
const writer = user("writer");

const question = {
  name: "Orders of A",
  dataset: "orders",
  metric: "orders",
  dimension: "shop",
  filters: { shop: "a" },
};

const boot = async (backend: "postgres" | "sqlite") => {
  const alepha =
    backend === "postgres"
      ? Alepha.create().with(AlephaOrmTestPostgres)
      : Alepha.create({ env: { DATABASE_URL: ":memory:" } });
  alepha.with(AlephaSecurity).with(AlephaApiAnalyticsTabs);
  alepha.inject(Roles);
  alepha.inject(Datasets);
  const api = alepha.inject(AdminAnalyticsTabController);
  await alepha.start();
  return { alepha, api };
};

describe.each(["sqlite", "postgres"] as const)(
  "AdminAnalyticsTabController on %s",
  (backend) => {
    it("saves a question every reader sees, then changes and deletes it", async ({
      expect,
    }) => {
      const { api } = await boot(backend);
      const saved = await api.createAnalyticsTab.run(
        { body: question },
        writer,
      );
      expect(saved).toEqual({ id: saved.id, ...question });
      await api.createAnalyticsTab.run(
        { body: { ...question, name: "All", filters: undefined } },
        writer,
      );
      expect(
        (await api.listAnalyticsTabs.run({}, reader)).map((it) => [
          it.name,
          it.filters,
        ]),
      ).toEqual([
        ["Orders of A", { shop: "a" }],
        ["All", {}],
      ]);

      await api.updateAnalyticsTab.run(
        {
          params: { id: saved.id },
          body: { ...question, filters: { shop: "b" } },
        },
        writer,
      );
      expect((await api.listAnalyticsTabs.run({}, reader))[0].filters).toEqual({
        shop: "b",
      });

      await api.deleteAnalyticsTab.run({ params: { id: saved.id } }, writer);
      expect(
        (await api.listAnalyticsTabs.run({}, reader)).map((it) => it.name),
      ).toEqual(["All"]);
      await expect(
        api.deleteAnalyticsTab.run({ params: { id: saved.id } }, writer),
      ).rejects.toThrow(NotFoundError);
    });

    it("refuses a write without the permission", async ({ expect }) => {
      const { api } = await boot(backend);
      await expect(
        api.createAnalyticsTab.run({ body: question }, reader),
      ).rejects.toThrow(ForbiddenError);
      await expect(
        api.listAnalyticsTabs.run({}, user("nobody")),
      ).rejects.toThrow(ForbiddenError);
    });

    it("refuses a question the page could not ask", async ({ expect }) => {
      const { api } = await boot(backend);
      for (const wrong of [
        { dataset: "gone" },
        { dataset: "hidden" },
        { metric: "gone" },
        { dimension: "page" },
        { filters: { page: "/" } },
      ]) {
        await expect(
          api.createAnalyticsTab.run(
            { body: { ...question, ...wrong } },
            writer,
          ),
        ).rejects.toThrow(BadRequestError);
      }
    });

    it("stops at the most tabs a page can hold", async ({ expect }) => {
      const { alepha, api } = await boot(backend);
      const tabs = alepha.inject(AnalyticsTabService);
      for (let i = 0; i < AnalyticsTabService.MAX_TABS; i++) {
        await tabs.create({ ...question, name: `Tab ${i}` });
      }
      await expect(
        api.createAnalyticsTab.run({ body: question }, writer),
      ).rejects.toThrow(BadRequestError);
    });
  },
);
