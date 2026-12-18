import { CoreTestEntities, createTestProject } from "@lore/core/testing";
import { ProjectErrorController } from "@lore/ship/api";
import { projectErrors, sigils } from "@lore/ship/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import { AlephaApiUsers, users } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

class Repos {
  users = $repository(users);
  sigils = $repository(sigils);
  errors = $repository(projectErrors);
}

interface ErrorListMcpResponse {
  jsonrpc: string;
  id: number;
  error?: { code: number; message: string };
  result?: {
    isError?: boolean;
    content?: Array<{ type: string; text: string }>;
    structuredContent?: {
      errors: Array<{
        id: number;
        status: string;
        count: number;
        name: string;
      }>;
      total: number;
      hasMore: boolean;
      openCount: number;
      awaitingTrust: number;
      sigils: Array<{ id: string; label: string }>;
    };
  };
}

describe("ProjectErrorController.listProjectErrors and ProjectErrorTools.error_list pagination (#Q5536)", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    if (alepha) {
      await alepha.stop();
      alepha = undefined;
    }
  });

  const setup = async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaMcp);
    bootLore(alepha, ["api", "mcp"]);
    const repos = alepha.inject(Repos);
    alepha.inject(CoreTestEntities);
    const violations = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();

    const rules = alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;

    const user = await repos.users.create({
      username: "error-list-owner",
      email: "error-list-owner@example.app",
      roles: ["user"],
    });
    const owner: UserAccountToken = { id: user.id, roles: ["user"] };
    const project = await createTestProject(alepha, {
      createdBy: user.id,
      capabilities: [{ key: "ship", options: { track: true } }],
    });
    const keyRes = await alepha
      .inject(ApiKeyController)
      .createApiKey.fetch(
        { body: { name: "MCP Error List Key" } },
        { user: owner },
      );
    const sigilA = await repos.sigils.create({
      projectId: project.id,
      name: "app-a/production",
      tokenHash: "hash-a",
      tokenPrefix: "sg_a",
      kinds: ["errors"],
    });
    const sigilB = await repos.sigils.create({
      projectId: project.id,
      name: "app-b/production",
      tokenHash: "hash-b",
      tokenPrefix: "sg_b",
      kinds: ["errors"],
    });

    const controller = alepha.inject(ProjectErrorController);
    const server = alepha.inject(NodeHttpServerProvider);
    const baseUrl = server.hostname;

    const callErrorList = async (args: Record<string, unknown>) => {
      const response = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${keyRes.data.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "error_list", arguments: args },
        }),
      });
      const body = (await response.json()) as ErrorListMcpResponse;
      return { status: response.status, body };
    };

    return {
      alepha,
      repos,
      violations,
      owner,
      project,
      sigilA,
      sigilB,
      controller,
      callErrorList,
    };
  };

  it("bounds and paginates >1000 resolved errors on HTTP and POST /mcp without db.unbounded-read or response.too-large", async ({
    expect,
  }) => {
    const w = await setup();
    const heavyStack = `TypeError: exploded\n${"    at fn (/app/bundle.js:42:10)\n".repeat(100)}`;
    const heavyMessage = `Error detail "quoted" ${"x".repeat(1500)}`;

    // Seed 1,050 resolved error rows (>1,000 rows and >5 MB total when doubled in MCP).
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 1050; i += 1) {
      const day = String((i % 28) + 1).padStart(2, "0");
      rows.push({
        projectId: w.project.id,
        sigilId: i % 2 === 0 ? w.sigilA.id : w.sigilB.id,
        fingerprint: `resolved-fp-${i}`,
        name: "TypeError",
        message: heavyMessage,
        stack: heavyStack,
        sourceUrl: `https://example.app/page/${i}`,
        origin: "server",
        count: i + 1,
        status: "resolved",
        resolvedAt: "2026-11-10T10:00:00.000Z",
        trustedAt: "2026-11-01T10:00:00.000Z",
        firstSeenAt: `2026-11-${day}T08:00:00.000Z`,
        lastSeenAt: `2026-11-${day}T09:00:00.000Z`,
      });
    }
    for (let i = 0; i < rows.length; i += 100) {
      await w.repos.errors.createMany(rows.slice(i, i + 100) as never);
    }

    // Seed 2 open errors (1 trusted violation, 1 untrusted client crash linked to a resolved server crash)
    // plus 1 quest-forwarded error.
    await w.repos.errors.create({
      projectId: w.project.id,
      sigilId: w.sigilA.id,
      fingerprint: "open-violation",
      name: "RuntimeViolation: db.slow-query",
      message: "slow query",
      stack: "Error\n    at query (db.ts:1:1)",
      sourceUrl: "rule:db.slow-query GET /api/items",
      origin: "server",
      count: 5000,
      status: "open",
      trustedAt: "2026-12-01T00:00:00.000Z",
      firstSeenAt: "2026-12-01T00:00:00.000Z",
      lastSeenAt: "2026-12-02T00:00:00.000Z",
      violation: {
        rule: "db.slow-query",
        measured: 600,
        limit: 500,
        unit: "ms",
        coldStart: false,
      },
    });
    const openClient = await w.repos.errors.create({
      projectId: w.project.id,
      sigilId: w.sigilB.id,
      fingerprint: "open-client-linked",
      name: "INTERNAL_SERVER_ERROR",
      message: "listItems: Internal Server Error",
      stack: "",
      sourceUrl: "https://example.app/items",
      origin: "client",
      route: "GET /api/items",
      requestId: "req-cross-page",
      count: 4000,
      status: "open",
      firstSeenAt: "2026-12-01T00:00:00.000Z",
      lastSeenAt: "2026-12-03T00:00:00.000Z",
    });
    const resolvedServerPeer = await w.repos.errors.create({
      projectId: w.project.id,
      sigilId: w.sigilB.id,
      fingerprint: "resolved-server-linked",
      name: "Error",
      message: "db failure",
      stack: "Error\n    at listItems (api.ts:1:1)",
      sourceUrl: "/api/items",
      origin: "server",
      requestId: "req-cross-page",
      count: 1,
      status: "resolved",
      resolvedAt: "2026-12-01T12:00:00.000Z",
      trustedAt: "2026-12-01T00:00:00.000Z",
      firstSeenAt: "2026-12-01T00:00:00.000Z",
      lastSeenAt: "2026-12-01T01:00:00.000Z",
    });
    await w.repos.errors.create({
      projectId: w.project.id,
      sigilId: w.sigilA.id,
      fingerprint: "forwarded-error",
      name: "RangeError",
      message: "forwarded",
      stack: "RangeError",
      sourceUrl: "/api/range",
      origin: "server",
      count: 3000,
      status: "quest:42",
      trustedAt: "2026-12-01T00:00:00.000Z",
      firstSeenAt: "2026-12-01T00:00:00.000Z",
      lastSeenAt: "2026-12-04T00:00:00.000Z",
    });

    const totalAll = 1050 + 4;

    // 1) HTTP listProjectErrors with includeResolved: true stays bounded & violation-free.
    w.violations.clear();
    const httpFirst = await w.controller.listProjectErrors.fetch(
      {
        params: { projectId: w.project.id },
        query: { includeResolved: true },
      },
      { user: w.owner },
    );
    w.violations.expectNone("db.unbounded-read");
    w.violations.expectNone("response.too-large");
    expect(httpFirst.data.items).toHaveLength(50);
    expect(httpFirst.data.total).toBe(totalAll);
    expect(httpFirst.data.hasMore).toBe(true);
    expect(httpFirst.data.openCount).toBe(2);
    expect(httpFirst.data.awaitingTrust).toBe(1);
    expect(httpFirst.data.items[0]?.fingerprint).toBe("open-violation");

    // Cross-page linkedError still pairs an open client row with its resolved server peer.
    w.violations.clear();
    const openOnly = await w.controller.listProjectErrors.fetch(
      {
        params: { projectId: w.project.id },
        query: { status: ["open"] },
      },
      { user: w.owner },
    );
    w.violations.expectNone("db.unbounded-read");
    expect(openOnly.data.total).toBe(2);
    expect(openOnly.data.hasMore).toBe(false);
    const clientRow = openOnly.data.items.find((it) => it.id === openClient.id);
    expect(clientRow?.linkedError).toEqual({
      id: resolvedServerPeer.id,
      origin: "server",
    });

    // Server-side filters & sort (tail page, type, sigilId, sort).
    const tail = await w.controller.listProjectErrors.fetch(
      {
        params: { projectId: w.project.id },
        query: { includeResolved: true, limit: 100, offset: 1000 },
      },
      { user: w.owner },
    );
    expect(tail.data.items).toHaveLength(54);
    expect(tail.data.hasMore).toBe(false);

    const violationsOnly = await w.controller.listProjectErrors.fetch(
      {
        params: { projectId: w.project.id },
        query: { includeResolved: true, type: "violation" },
      },
      { user: w.owner },
    );
    expect(violationsOnly.data.total).toBe(1);
    expect(violationsOnly.data.items[0]?.fingerprint).toBe("open-violation");

    const byLastSeenDesc = await w.controller.listProjectErrors.fetch(
      {
        params: { projectId: w.project.id },
        query: {
          includeResolved: true,
          sigilId: w.sigilA.id,
          sort: "-lastSeenAt",
          limit: 2,
        },
      },
      { user: w.owner },
    );
    expect(byLastSeenDesc.data.items.map((it) => it.fingerprint)).toEqual([
      "forwarded-error",
      "open-violation",
    ]);

    // 2) MCP POST /mcp error_list with include_resolved: true (default 50 & max 100) stays bounded.
    w.violations.clear();
    const mcpDefault = await w.callErrorList({
      project: w.project.id,
      include_resolved: true,
    });
    w.violations.expectNone("db.unbounded-read");
    w.violations.expectNone("response.too-large");
    expect(mcpDefault.status).toBe(200);
    expect(mcpDefault.body.error).toBeUndefined();
    expect(mcpDefault.body.result?.isError).not.toBe(true);
    expect(mcpDefault.body.result?.structuredContent?.errors).toHaveLength(50);
    expect(mcpDefault.body.result?.structuredContent?.total).toBe(totalAll);
    expect(mcpDefault.body.result?.structuredContent?.hasMore).toBe(true);
    expect(mcpDefault.body.result?.structuredContent?.openCount).toBe(2);
    expect(mcpDefault.body.result?.structuredContent?.awaitingTrust).toBe(1);

    w.violations.clear();
    const mcpMaxPage1 = await w.callErrorList({
      project: w.project.id,
      include_resolved: true,
      limit: 100,
      offset: 0,
    });
    const mcpMaxPage2 = await w.callErrorList({
      project: w.project.id,
      include_resolved: true,
      limit: 100,
      offset: 100,
    });
    w.violations.expectNone("db.unbounded-read");
    w.violations.expectNone("response.too-large");
    const ids1 = new Set(
      mcpMaxPage1.body.result?.structuredContent?.errors.map((e) => e.id) ?? [],
    );
    const ids2 = new Set(
      mcpMaxPage2.body.result?.structuredContent?.errors.map((e) => e.id) ?? [],
    );
    expect(ids1.size).toBe(100);
    expect(ids2.size).toBe(100);
    for (const id of ids2) {
      expect(ids1.has(id)).toBe(false);
    }
  });
});
