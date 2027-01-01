import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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
 * The same, read in a Node process: a Node entry may import what the Bun
 * barrels leave out, so Bun cannot load every one of them.
 */
const servicesOnNode = (entry: string): Record<string, string[]> =>
  JSON.parse(
    execFileSync(
      "node",
      [
        "--input-type=module",
        "--eval",
        `
const { Alepha, Module } = await import("alepha");
const alepha = Alepha.create({ env: { NODE_ENV: "test" } });
const modules = {};
const exported = await import(${JSON.stringify(pathToFileURL(join(src, entry)).href)});
for (const value of Object.values(exported)) {
  if (typeof value !== "function" || !Module.is(value)) continue;
  const { options } = new value(alepha);
  modules[options.name] = (options.services ?? []).map((it) => it.name).sort();
}
console.log(JSON.stringify(modules));`,
      ],
      { encoding: "utf8" },
    ),
  );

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
      const node = servicesOnNode(entry.replace("index.bun.ts", "index.ts"));
      expect(Object.keys(node)).not.toEqual([]);
      expect(await servicesOf(entry)).toEqual(node);
    });
  }
});
