import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { Alepha, Module, type Service } from "alepha";
import { describe, expect, it } from "vitest";

const src = resolve(import.meta.dirname, "../..");

const bunEntries = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith("/index.bun.ts"))
  .sort();

/** The services each module an entry exports registers, by module name. */
const servicesOf = async (entry: string) => {
  const alepha = Alepha.create({ env: { NODE_ENV: "test" } });
  const modules: Record<string, string[]> = {};
  const exported = (await import(join(src, entry))) as Record<string, unknown>;
  for (const value of Object.values(exported)) {
    if (typeof value !== "function" || !Module.is(value as Service)) continue;
    const { options } = new (value as any)(alepha);
    modules[options.name] = (options.services ?? [])
      .map((service: Service) => service.name)
      .sort();
  }
  return modules;
};

/**
 * A module with an `index.bun.ts` is declared twice, and a service listed in
 * the Node entry alone is only missed at run time, under Bun.
 */
describe("the Bun entries", () => {
  it("finds them", () => {
    expect(bunEntries).toContain("orm/core/index.bun.ts");
  });

  for (const entry of bunEntries) {
    it(`${entry} registers the services its Node entry does`, async () => {
      const node = await servicesOf(entry.replace("index.bun.ts", "index.ts"));
      expect(Object.keys(node)).not.toEqual([]);
      expect(await servicesOf(entry)).toEqual(node);
    });
  }
});
