import { CatalogService, orderConfig, products } from "@alepha/commerce";
import { sellerIdentityAtom } from "@alepha/commerce/invoicing";
import { PromotionService } from "@alepha/commerce/promotions";
import { ShippingService } from "@alepha/commerce/shipping";
import { $hook, Alepha, AlephaError } from "alepha";
import { $repository } from "alepha/orm";
import { describe, it } from "vitest";

import { ShopApi } from "../index.ts";
import { ShopSeed } from "../ShopSeed.ts";

/**
 * The seed, run again on demand: what a restart does.
 */
class RestartedSeed extends ShopSeed {
  public restart(): Promise<void> {
    return this.seed();
  }
}

/**
 * The tables read, in order, and a read to fail.
 */
class Reads {
  public readonly tables: string[] = [];
  public failing?: string;
  public readonly products = $repository(products);

  protected readonly onRead = $hook({
    on: "repository:read:before",
    handler: ({ tableName }) => {
      this.tables.push(tableName);
      if (tableName === this.failing) {
        throw new AlephaError("D1 query timed out");
      }
    },
  });
}

describe("shop: the seed", () => {
  const boot = () => {
    const alepha = Alepha.create({
      env: {
        APP_NAME: "SHOP_TEST",
        DATABASE_URL: ":memory:",
        LOG_LEVEL: "silent",
      },
    })
      .with({ provide: ShopSeed, use: RestartedSeed })
      .with(ShopApi);
    return { alepha, reads: alepha.inject(Reads) };
  };

  it("fills an empty shop before the app is ready, then checks it in one catalogue read and duplicates nothing", async ({
    expect,
  }) => {
    const { alepha, reads } = boot();
    await alepha.start();
    const shipping = alepha.inject(ShippingService);

    const seeded = await reads.products.findMany({});
    expect(seeded).toHaveLength(7);
    expect(await shipping.listZones()).toHaveLength(2);
    expect(
      await alepha.inject(PromotionService).findByCode("BIENVENUE10"),
    ).toBeDefined();

    // One piece gone: only that one comes back.
    const catalog = alepha.inject(CatalogService);
    const [gone] = seeded;
    await reads.products.deleteById(gone!.id, { force: true });
    await alepha.inject(RestartedSeed).restart();
    expect((await catalog.findBySlug(gone!.slug))?.id).not.toBe(gone!.id);

    reads.tables.length = 0;
    await alepha.inject(RestartedSeed).restart();
    expect(reads.tables).toHaveLength(3);
    expect(
      reads.tables.filter((it) => it === "commerce_products"),
    ).toHaveLength(1);
    expect(await reads.products.count({})).toBe(7);
    expect(await shipping.listZones()).toHaveLength(2);
  });

  it("starts when the seed cannot read, with the seller and the currencies set", async ({
    expect,
  }) => {
    const { alepha, reads } = boot();
    reads.failing = "commerce_products";

    await alepha.start();

    expect(alepha.isStarted()).toBe(true);
    expect(reads.tables).toContain("commerce_products");
    expect(alepha.store.get(sellerIdentityAtom.key)).toMatchObject({
      name: "Atelier Aurore",
    });
    expect(alepha.store.get(orderConfig.key)?.currencies).toEqual([
      "EUR",
      "CHF",
    ]);

    // The next start finds the database back, and fills the shop.
    reads.failing = undefined;
    await alepha.inject(RestartedSeed).restart();
    expect(await reads.products.count({})).toBe(7);
  });
});
