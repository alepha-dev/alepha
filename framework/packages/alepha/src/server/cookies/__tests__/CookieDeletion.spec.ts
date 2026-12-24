import { Alepha, z } from "alepha";
import { $route, ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { $cookie } from "../index.ts";

/**
 * A browser reads a missing `SameSite` as `Lax`, and a cross-site iframe's
 * response can then not delete the cookie (#Q6317).
 */
class EmbedApp {
  embed = $cookie({
    name: "embed",
    sameSite: "none",
    schema: z.text({ size: "rich" }),
  });

  large = $cookie({ name: "large", schema: z.text({ size: "rich" }) });

  site = $cookie({ name: "site", schema: z.text() });

  strict = $cookie({ name: "strict", sameSite: "strict", schema: z.text() });

  drop = $route({
    path: "/drop",
    handler: () => {
      this.embed.del();
      this.site.del();
      this.strict.del();
      return "ok";
    },
  });

  read = $route({
    path: "/read",
    handler: () => this.embed.get() ?? "",
  });

  shorten = $route({
    path: "/shorten",
    handler: () => {
      this.embed.set("x");
      return "ok";
    },
  });

  lengthen = $route({
    path: "/lengthen",
    handler: () => {
      this.large.set("n".repeat(5000), { sameSite: "none" });
      return "ok";
    },
  });
}

describe("$cookie deletion", () => {
  const boot = async (proto = "https") => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(EmbedApp);
    await alepha.start();
    const hostname = alepha.inject(ServerProvider).hostname;
    return async (path: string, cookie = "") => {
      const response = await fetch(`${hostname}${path}`, {
        headers: { "x-forwarded-proto": proto, cookie },
      });
      return Object.fromEntries(
        response.headers.getSetCookie().map((header) => {
          const [pair = "", ...attributes] = header.split("; ");
          return [pair, attributes.sort()];
        }),
      );
    };
  };

  const crossSite = ["Max-Age=0", "Path=/", "SameSite=none", "Secure"];

  it("carries SameSite=None and Secure for a cookie declared none, and no SameSite for the others", async ({
    expect,
  }) => {
    const call = await boot();
    expect(await call("/drop")).toEqual({
      "app.embed=": crossSite,
      "app.site=": ["Max-Age=0", "Path=/", "Secure"],
      "app.strict=": ["Max-Age=0", "Path=/", "Secure"],
    });
  });

  it("carries them on every chunk, deleted or left stale by a shorter write", async ({
    expect,
  }) => {
    const call = await boot();
    const chunks = "app.embed.0=2~a; app.embed.1=b";
    expect(await call("/drop", chunks)).toMatchObject({
      "app.embed=": crossSite,
      "app.embed.0=": crossSite,
      "app.embed.1=": crossSite,
    });
    expect(await call("/shorten", chunks)).toMatchObject({
      "app.embed.0=": crossSite,
      "app.embed.1=": crossSite,
    });
  });

  it("carries them on a stale copy when this write alone is none", async ({
    expect,
  }) => {
    const call = await boot();
    expect(await call("/lengthen", "app.large=old")).toMatchObject({
      "app.large=": crossSite,
    });
  });

  it("carries them when an unreadable cookie is dropped", async ({
    expect,
  }) => {
    const call = await boot();
    expect(await call("/read", "app.embed=not-json")).toEqual({
      "app.embed=": crossSite,
    });
  });

  it("leaves SameSite out over plain http, where none without Secure is refused", async ({
    expect,
  }) => {
    const call = await boot("http");
    expect(await call("/drop")).toMatchObject({
      "app.embed=": ["Max-Age=0", "Path=/"],
    });
  });
});
