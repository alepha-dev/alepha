import { describe, expect, it } from "bun:test";

import { Alepha } from "alepha";

import {
  COPILOT_QUOTA_METHOD,
  copilotQuotaLine,
  copilotUserUrl,
  fetchCopilotQuota,
  parseCopilotUser,
} from "../src/runners/copilotQuota.ts";
import { ToolProbes } from "../src/runners/ToolProbes.ts";

/**
 * `copilot_internal/user`'s answer, as recorded on 2026-12-16 (values and
 * ids changed, the fields Bay ignores cut).
 */
const RECORDED = {
  login: "octocat",
  copilot_plan: "individual",
  token_based_billing: true,
  quota_reset_date: "2027-01-01",
  quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
  quota_snapshots: {
    chat: { entitlement: 0, percent_remaining: 100, unlimited: true },
    completions: { entitlement: 0, percent_remaining: 100, unlimited: true },
    premium_interactions: {
      entitlement: 40000,
      remaining: 9600,
      percent_remaining: 24,
      overage_permitted: true,
      overage_count: 0,
      unlimited: false,
      has_quota: true,
      token_based_billing: true,
    },
  },
};

const RESET = Date.parse("2027-01-01T00:00:00.000Z") / 1000;

const premium = (patch: Record<string, unknown>) => ({
  ...RECORDED,
  quota_snapshots: {
    ...RECORDED.quota_snapshots,
    premium_interactions: {
      ...RECORDED.quota_snapshots.premium_interactions,
      ...patch,
    },
  },
});

const respond = (
  status: number,
  body: unknown,
  seen?: Request[],
): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen?.push(new Request(input, init));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;

describe("a Copilot account's monthly quota", () => {
  it("reads the used share of the allowance and the reset", () => {
    expect(parseCopilotUser(RECORDED)).toEqual({
      status: "allowed",
      utilization: 0.76,
      resetsAt: RESET,
      overage: true,
    });
  });

  it("is rejected once spent, unless overage is permitted", () => {
    expect(
      parseCopilotUser(
        premium({ percent_remaining: 0, overage_permitted: false }),
      ),
    ).toMatchObject({ status: "rejected", utilization: 1, overage: false });
    expect(parseCopilotUser(premium({ percent_remaining: 0 }))).toMatchObject({
      status: "allowed",
      utilization: 1,
      overage: true,
    });
  });

  it("has no bar for an unlimited or empty allowance, or an answer it cannot read", () => {
    expect(parseCopilotUser(premium({ unlimited: true }))).toBeUndefined();
    // A free plan: no premium allowance, which would read as spent.
    expect(
      parseCopilotUser(premium({ entitlement: 0, percent_remaining: 0 })),
    ).toBeUndefined();
    expect(parseCopilotUser({ login: "octocat" })).toBeUndefined();
    expect(parseCopilotUser("nope")).toBeUndefined();
  });

  it("asks github.com, or the Enterprise host Copilot runs on", () => {
    expect(copilotUserUrl()).toBe(
      "https://api.github.com/copilot_internal/user",
    );
    expect(copilotUserUrl("acme.ghe.com")).toBe(
      "https://api.acme.ghe.com/copilot_internal/user",
    );
  });

  it("asks with the account's token, and knows nothing on a refusal", async () => {
    const seen: Request[] = [];
    expect(
      await fetchCopilotQuota("ghp_tok", null, respond(200, RECORDED, seen)),
    ).toMatchObject({ utilization: 0.76 });
    expect(seen[0]!.url).toBe("https://api.github.com/copilot_internal/user");
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer ghp_tok");

    expect(
      await fetchCopilotQuota("ghp_tok", null, respond(401, {})),
    ).toBeUndefined();

    const probes = Alepha.create().inject(ToolProbes) as ToolProbes & {
      fetcher: typeof fetch;
    };
    probes.fetcher = respond(200, RECORDED);
    expect(await probes.copilotAccountQuota("ghp_tok")).toMatchObject({
      utilization: 0.76,
    });
  });

  it("writes one ACP extension notification, with no token in it", () => {
    const quota = parseCopilotUser(RECORDED)!;
    const line = copilotQuotaLine(quota);
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({
      jsonrpc: "2.0",
      method: COPILOT_QUOTA_METHOD,
      params: {
        agent: "copilot",
        windows: {
          monthly: {
            status: "allowed",
            utilization: 0.76,
            resetsAt: RESET,
            isUsingOverage: false,
          },
        },
      },
    });
  });
});
