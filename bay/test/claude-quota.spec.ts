import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import {
  CLAUDE_OAUTH_BETA,
  CLAUDE_USAGE_URL,
  claudeAccessToken,
  fetchClaudeUsage,
  parseClaudeUsage,
  parseRateLimitEvent,
} from "../src/runners/claudeQuota.ts";
import type { JobsUser } from "../src/runners/ProcessRunner.ts";
import { ToolProbes } from "../src/runners/ToolProbes.ts";

/** The usage endpoint's answer, as recorded (values changed). */
const RECORDED = {
  five_hour: { utilization: 5, resets_at: "2026-12-13T14:00:00.000000+00:00" },
  seven_day: { utilization: 87, resets_at: "2026-12-17T08:00:00+00:00" },
  seven_day_oauth_apps: null,
  seven_day_opus: { utilization: 12.34, resets_at: null },
  seven_day_sonnet: null,
  extra_usage: { is_enabled: false },
};

const QUOTA = [
  {
    label: "5h",
    group: "Claude",
    usedPercent: 5,
    resetsAt: "2026-12-13T14:00:00.000Z",
  },
  {
    label: "weekly",
    group: "Claude",
    usedPercent: 87,
    resetsAt: "2026-12-17T08:00:00.000Z",
  },
  { label: "weekly Opus", group: "Claude", usedPercent: 12.3 },
];

const respond = (
  status: number,
  body: unknown,
  seen?: Request[],
): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen?.push(new Request(input, init));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;

describe("the host Claude sign-in's quota", () => {
  it("maps the usage endpoint's windows to quota buckets", () => {
    expect(parseClaudeUsage(RECORDED)).toEqual(QUOTA);
    expect(parseClaudeUsage({})).toBeUndefined();
    expect(parseClaudeUsage("nope")).toBeUndefined();
  });

  it("asks the endpoint read-only with the token, and a 401 is unknown", async () => {
    const seen: Request[] = [];
    expect(await fetchClaudeUsage("tok", respond(200, RECORDED, seen))).toEqual(
      QUOTA,
    );
    expect(seen[0]!.url).toBe(CLAUDE_USAGE_URL);
    expect(seen[0]!.method).toBe("GET");
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer tok");
    expect(seen[0]!.headers.get("anthropic-beta")).toBe(CLAUDE_OAUTH_BETA);
    expect(
      await fetchClaudeUsage(
        "tok",
        respond(401, { error: { type: "authentication_error" } }),
      ),
    ).toBeUndefined();
    const broken = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await fetchClaudeUsage("tok", broken)).toBeUndefined();
  });

  it("never uses an expired token", () => {
    const stored = (expiresAt: number) =>
      JSON.stringify({
        claudeAiOauth: { accessToken: "tok", refreshToken: "r", expiresAt },
      });
    expect(claudeAccessToken(stored(2_000), 1_000)).toBe("tok");
    expect(claudeAccessToken(stored(1_000), 2_000)).toBeUndefined();
    expect(claudeAccessToken("{}")).toBeUndefined();
    expect(claudeAccessToken("not json")).toBeUndefined();
  });

  it("reads a job's rate-limit event, keyed or listed", () => {
    expect(
      parseRateLimitEvent(
        JSON.stringify({
          type: "rate_limit_event",
          rate_limit_info: {
            unifiedWindows: {
              five_hour: { utilization: 0.4, resetsAt: 1_797_170_400 },
              seven_day: { utilization: 61, resetsAt: 1_797_500_000 },
            },
          },
        }),
      ),
    ).toEqual([
      {
        label: "5h",
        group: "Claude",
        usedPercent: 0.4,
        resetsAt: "2026-12-13T14:00:00.000Z",
      },
      {
        label: "weekly",
        group: "Claude",
        usedPercent: 61,
        resetsAt: new Date(1_797_500_000_000).toISOString(),
      },
    ]);
    expect(
      parseRateLimitEvent(
        JSON.stringify({
          type: "rate_limit_event",
          unifiedWindows: [{ window: "fiveHour", utilization: 9 }],
        }),
      ),
    ).toEqual([{ label: "5h", group: "Claude", usedPercent: 9 }]);
    expect(parseRateLimitEvent('{"type":"result"}')).toBeUndefined();
  });

  it("probes with the jobs user's stored token, falls back to the last event, else nothing", async () => {
    const home = await mkdtemp(join(tmpdir(), "bay-claude-"));
    try {
      const user: JobsUser = {
        name: "runner",
        uid: 1,
        gid: 1,
        home,
        asSelf: true,
      };
      const probes = Alepha.create().inject(ToolProbes) as ToolProbes & {
        fetcher: typeof fetch;
      };
      probes.fetcher = respond(401, {});
      await mkdir(join(home, ".claude"));
      await writeFile(
        join(home, ".claude", ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "tok",
            expiresAt: Date.now() + 3_600_000,
          },
        }),
      );
      // A 401 and no event: unknown, no bars.
      expect(await probes.claudeQuota(user)).toBeUndefined();

      probes.noteClaudeLine(
        user,
        JSON.stringify({
          type: "rate_limit_event",
          unifiedWindows: { seven_day: { utilization: 40 } },
        }),
      );
      expect(await probes.claudeQuota(user)).toEqual([
        { label: "weekly", group: "Claude", usedPercent: 40 },
      ]);

      const seen: Request[] = [];
      probes.fetcher = respond(200, RECORDED, seen);
      expect(await probes.claudeQuota(user)).toEqual(QUOTA);
      expect(seen[0]!.headers.get("authorization")).toBe("Bearer tok");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
