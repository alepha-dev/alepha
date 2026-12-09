import { describe, it } from "vitest";

import type { StackModel } from "../src/api/schemas/stackModelSchema.ts";
import { StackTargets } from "../src/api/services/StackTargets.ts";
import { TestHostnameResolver } from "../src/api/services/TestHostnameResolver.ts";

/**
 * What closing a front-door host's public ports takes away on Lore's side
 * (#Q4874): the sslip test names, which point at an address nothing listens
 * on any more, and raw TCP ports, which a tunnel does not carry.
 */
describe("a front-door host with its public ports closed", () => {
  const closed = {
    slug: "home-1",
    publicIp: "203.0.113.10",
    frontDoor: "cloudflare" as const,
    publicListeners: "closed" as const,
  };

  it("gets no test hostname, while an open one still does", ({ expect }) => {
    const names = new TestHostnameResolver();

    expect(names.hostnameFor(closed, "shop", "production")).toBeUndefined();
    expect(
      names.hostnameFor(
        { ...closed, publicListeners: "open" },
        "shop",
        "production",
      ),
    ).toBe("production-shop.203-0-113-10.sslip.io");
  });

  it("refuses x-lore.tcp and x-lore.tls, naming the front door", ({
    expect,
  }) => {
    const targets = new StackTargets();
    const model = {
      services: [
        { name: "web", kind: "app" },
        { name: "mqtt", kind: "service", tcp: 1883 },
        { name: "mqtts", kind: "service", tcp: 8883, tls: true },
      ],
    } as unknown as StackModel;

    expect(() => targets.assertFrontDoor(model, closed)).toThrow(
      /service mqtt: x-lore\.tcp opens public port 1883[\s\S]*service mqtts: x-lore\.tls opens public port 8883[\s\S]*front door/,
    );
    expect(() =>
      targets.assertFrontDoor(model, { ...closed, publicListeners: "open" }),
    ).not.toThrow();
    expect(() =>
      targets.assertFrontDoor(model, { slug: "vps", frontDoor: "none" }),
    ).not.toThrow();
  });
});
