import { Alepha } from "alepha";
import { ServerProvider } from "alepha/server";
import { describe, expect, it } from "vitest";

import { SIGIL_BROWSER_VIOLATION_RULES } from "../../shared/sigilBrowserViolations.ts";
import { SigilProxyController } from "../SigilProxyController.ts";
import { SigilSinkProvider } from "../SigilSinkProvider.ts";

class FakeSink extends SigilSinkProvider {
  public ingested: any[] = [];

  override async ingest(env: any, meta?: any) {
    this.ingested.push({ env, meta });
  }
}

const make = () =>
  Alepha.create({
    env: {
      NODE_ENV: "production",
      APP_SECRET: "test-secret",
      SERVER_PORT: 0,
    },
  })
    .with({ provide: SigilSinkProvider, use: FakeSink })
    .with(SigilProxyController);

describe("SigilProxyController — browser runtime violations (#Q5384)", () => {
  it("forwards allowlisted browser violations with origin: 'client' and strips context", async () => {
    const alepha = make();
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;
      const sink = alepha.inject(SigilSinkProvider) as FakeSink;

      for (const rule of SIGIL_BROWSER_VIOLATION_RULES) {
        const res = await fetch(`${host}/api/sigil/ingest`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": "TestBrowser/1.0",
          },
          body: JSON.stringify({
            errors: [
              {
                name: `RuntimeViolation: ${rule}`,
                message: "250 ms over the limit of 200 ms",
                stack: "",
                sourceUrl: `rule:${rule} /projects/:id`,
                origin: "server", // client attempt to spoof server origin
                action: `${rule} /projects/:id`,
                route: "/projects/:id",
                context: { secret: "should-strip" },
                violation: {
                  rule,
                  measured: 250,
                  limit: 200,
                  unit: "ms",
                  coldStart: false,
                },
              },
            ],
          }),
        });
        expect(res.status).toBe(200);
      }

      const forwarded = sink.ingested.flatMap((it) => it.env.errors);
      expect(forwarded).toHaveLength(SIGIL_BROWSER_VIOLATION_RULES.length);
      for (const [i, item] of forwarded.entries()) {
        expect(item.origin).toBe("client");
        expect(item.context).toBeUndefined();
        expect(item.violation).toEqual({
          rule: SIGIL_BROWSER_VIOLATION_RULES[i],
          measured: 250,
          limit: 200,
          unit: "ms",
          coldStart: false,
        });
      }
    } finally {
      await alepha.stop();
    }
  });

  it("drops spoofed server rules and out-of-bounds violation payloads", async () => {
    const alepha = make();
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;
      const sink = alepha.inject(SigilSinkProvider) as FakeSink;

      const cases = [
        {
          rule: "db.slow-query",
          measured: 500,
          limit: 100,
          unit: "ms",
          coldStart: false,
        },
        {
          rule: "security.open-write",
          measured: 1,
          limit: 0,
          unit: "count",
          coldStart: false,
        },
        {
          rule: "ui.slow-interaction",
          measured: -10,
          limit: 200,
          unit: "ms",
          coldStart: false,
        },
        {
          rule: "ui.slow-interaction",
          measured: 5_000_000,
          limit: 200,
          unit: "ms",
          coldStart: false,
        },
        {
          rule: "ui.slow-interaction",
          measured: 250,
          limit: 200,
          unit: "bytes",
          coldStart: false,
        },
      ];

      for (const violation of cases) {
        const res = await fetch(`${host}/api/sigil/ingest`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            errors: [
              {
                name: `RuntimeViolation: ${violation.rule}`,
                message: "spoofed",
                stack: "",
                sourceUrl: "https://example.app/",
                origin: "client",
                violation,
              },
            ],
          }),
        });
        expect(res.status).toBe(200);
      }

      const forwarded = sink.ingested.flatMap((it) => it.env.errors);
      expect(forwarded).toHaveLength(cases.length);
      for (const item of forwarded) {
        expect(item.origin).toBe("client");
        expect(item.violation).toBeUndefined();
      }
    } finally {
      await alepha.stop();
    }
  });

  it("rate-limits repeated client violations per cookieless (visitor, rule, route)", async () => {
    const alepha = make();
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;
      const sink = alepha.inject(SigilSinkProvider) as FakeSink;

      const send = (ua: string, route: string) =>
        fetch(`${host}/api/sigil/ingest`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": ua,
          },
          body: JSON.stringify({
            errors: [
              {
                name: "RuntimeViolation: ui.slow-interaction",
                message: "300 ms over the limit of 200 ms",
                stack: "",
                sourceUrl: `rule:ui.slow-interaction ${route}`,
                origin: "client",
                action: `ui.slow-interaction ${route}`,
                route,
                violation: {
                  rule: "ui.slow-interaction",
                  measured: 300,
                  limit: 200,
                  unit: "ms",
                  coldStart: false,
                },
              },
            ],
          }),
        });

      // Same visitor + same rule + same route: capped at 5 per window.
      for (let i = 0; i < 8; i++) {
        await send("VisitorA/1.0", "/projects/:id");
      }
      const sameKey = sink.ingested.flatMap((it) => it.env.errors);
      expect(sameKey).toHaveLength(5);

      // Different route for same visitor still passes.
      await send("VisitorA/1.0", "/settings");
      expect(sink.ingested.flatMap((it) => it.env.errors)).toHaveLength(6);

      // Different visitor on original route still passes.
      await send("VisitorB/1.0", "/projects/:id");
      expect(sink.ingested.flatMap((it) => it.env.errors)).toHaveLength(7);
    } finally {
      await alepha.stop();
    }
  });
});
