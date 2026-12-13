import { Alepha } from "alepha";
import { describe, it } from "vitest";

import type { StackModel } from "../src/api/schemas/stackModelSchema.ts";
import { StackMachines } from "../src/api/services/StackMachines.ts";
import { TestHostnameResolver } from "../src/api/services/TestHostnameResolver.ts";

/**
 * What a machine behind a Cloudflare tunnel takes away on Lore's side
 * (#Q4874, #Q5091): it opens no public port, so the sslip test names point
 * at an address nothing listens on, and raw TCP ports are not carried by a
 * tunnel.
 */
const machine = (mode: "cloudflare" | "caddy" | "none") => ({
  slug: "home-1",
  publicIp: "203.0.113.10",
  config: { apps: { ingress: { mode } } },
});

const modelOf = (...services: object[]) =>
  ({ services }) as unknown as StackModel;

describe("a machine behind a Cloudflare tunnel", () => {
  it("gets no test hostname, while a caddy one still does", ({ expect }) => {
    const names = new TestHostnameResolver();

    expect(
      names.hostnameFor(machine("cloudflare"), "shop", "production"),
    ).toBeUndefined();
    expect(names.hostnameFor(machine("caddy"), "shop", "production")).toBe(
      "production-shop.203-0-113-10.sslip.io",
    );
  });

  it("refuses x-lore.tcp and x-lore.tls, naming the tunnel", ({ expect }) => {
    const machines = Alepha.create().inject(StackMachines);
    const tcp = { name: "mqtt", kind: "service", tcp: 1883 };
    const tls = { name: "mqtts", kind: "service", tcp: 8883, tls: true };
    const model = modelOf({ name: "web", kind: "app" }, tcp, tls);

    expect(() =>
      machines.assertIngress(model, machine("cloudflare") as never),
    ).toThrow(
      /service mqtt: x-lore\.tcp opens public port 1883[\s\S]*service mqtts: x-lore\.tls opens public port 8883[\s\S]*Cloudflare tunnel/,
    );
    expect(() =>
      machines.assertIngress(model, machine("caddy") as never),
    ).not.toThrow();
    // Without an ingress in front, raw TCP opens, and there is no certificate
    // to serve TLS with.
    expect(() =>
      machines.assertIngress(modelOf(tcp), machine("none") as never),
    ).not.toThrow();
    expect(() =>
      machines.assertIngress(model, machine("none") as never),
    ).toThrow(/service mqtts: x-lore\.tls[\s\S]*runs no caddy ingress/);
  });
});
