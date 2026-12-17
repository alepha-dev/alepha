import { SIGIL_INGEST_PATH } from "@alepha/lore/sigil";
import {
  MachineCommandService,
  MachineService,
  ProjectRepositoryService,
} from "@lore/core/api";
import type { MachineApi } from "@lore/core/machine";
import {
  LoreShipApi,
  SigilTokenService,
  UptimePushService,
} from "@lore/ship/api";
import { sigils } from "@lore/ship/schemas";
import { createTestProject, DeployTestEntities } from "@lore/ship/testing";
import {
  $hook,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import {
  $tool,
  AlephaMcp,
  mcpStreamableHttpOptions,
  StreamableHttpMcpTransport,
} from "alepha/mcp";
import { $entity, $repository, AlephaOrm, db } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import {
  AlephaServerLinks,
  AlephaServerLinksClient,
  LinkProvider,
} from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

class TestRepos {
  sigils = $repository(sigils);
}

const started: Alepha[] = [];

afterEach(async () => {
  for (const alepha of started.splice(0)) {
    await alepha.stop().catch(() => {});
  }
});

describe("Runtime rules v2 on Lore (#Q5389)", () => {
  it("runs $machineAuth, machineEnrol, sigil ingest, and uptime push with zero security.open-write violations", async ({
    expect,
  }) => {
    const lore = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaServerLinks)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with(LoreShipApi);

    lore.inject(DeployTestEntities);
    const repos = lore.inject(TestRepos);
    lore.inject(ProjectRepositoryService);
    const rules = lore.inject(RuntimeRulesProvider);
    rules.options.log = false;
    const violations = lore.inject(RuntimeViolationRecorder);
    await lore.start();
    started.push(lore);

    const bay = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
      AlephaServerLinksClient,
    );
    await bay.start();
    started.push(bay);

    const hostname = lore.inject(NodeHttpServerProvider).hostname;
    const project = await createTestProject(lore, {
      capabilities: [{ key: "ship", options: { track: true, uptime: true } }],
    });

    // 1. Machine enrolment (opt-out) + $machineAuth write (withAuthorizedContext)
    const createdMachine = await lore.inject(MachineService).create({
      projectId: project.id,
      slug: "vps-cal",
    });
    const enrolClient = bay.inject(LinkProvider).client<MachineApi>({
      hostname,
      authorization: `Bearer ${createdMachine.enrolmentToken}`,
    });
    const { token: machineToken } = await enrolClient.machineEnrol({
      body: { version: "0.37.0", platform: "linux", arch: "x64" },
    });
    const commands = lore.inject(MachineCommandService);
    const command = await commands.markSent(
      await commands.enqueue(createdMachine.machine, {
        kind: "deploy",
        payload: {
          app: "acme",
          environment: "production",
          artifact: {
            id: "00000000-0000-4000-8000-000000000001",
            sha256: "a".repeat(64),
            size: 2,
          },
        },
      }),
    );
    const machineClient = bay.inject(LinkProvider).client<MachineApi>({
      hostname,
      authorization: `Bearer ${machineToken}`,
    });
    const res = await machineClient.machineResult({
      params: { id: command.id },
      body: {
        file: new File(['{"ok":true}'], "result.json", {
          type: "application/json",
        }),
      },
    });
    expect(res.stored).toBe(true);

    // 2. Sigil ingest (opt-out, verified by sigil bearer token)
    const minted = await lore.inject(SigilTokenService).mint(project.id);
    await repos.sigils.create({
      projectId: project.id,
      name: "cal-app",
      tokenHash: minted.hash,
      tokenPrefix: minted.prefix,
    });
    const ingestRes = await fetch(`${hostname}${SIGIL_INGEST_PATH}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${minted.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        errors: [
          {
            name: "TypeError",
            message: "calibration error",
            stack: "at cal (cal.ts:1:1)",
            sourceUrl: "/api/cal",
            origin: "server",
            ts: Date.now(),
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(204);

    // 3. Uptime push heartbeat (opt-out, verified by push token)
    const monitor = await lore.inject(UptimePushService).create(project.id, {
      name: "Heartbeat",
      intervalSecs: 60,
      timeoutSecs: 10,
      confirmations: 2,
      expect: {},
    });
    const pushRes = await fetch(`${hostname}/uptime/push/${monitor.token}`);
    expect(pushRes.status).toBe(204);

    violations.expectNone("security.open-write");
    violations.expectNone();
  });

  it("recognizes authenticated POST /mcp requests (and mcp:tool:call:end ORM writes) as authorized", async ({
    expect,
  }) => {
    const mcpAudit = $entity({
      name: "mcp_audit_log",
      schema: z.object({
        id: db.primaryKey(),
        tool: z.string(),
      }),
    });

    class McpAuditApp {
      audit = $repository(mcpAudit);

      ping = $tool({
        name: "ping_tool",
        description: "Health ping tool",
        schema: {
          params: z.object({}),
          result: z.object({ ok: z.boolean() }),
        },
        handler: async () => ({ ok: true }),
      });

      // Mirrors McpCallRates.onToolEnd -> OrmAnalyticsProvider writing to ORM
      // after the tool handler finishes, inside the outer POST /mcp request.
      onToolEnd = $hook({
        on: "mcp:tool:call:end",
        handler: async ({ name }) => {
          await this.audit.create({ tool: name });
        },
      });

      // Simulate resolved authenticated session/API-key user on POST /mcp.
      attachUser = $hook({
        on: "server:request:before",
        priority: "first",
        handler: ({ request }) => {
          if (request.headers.authorization === "Bearer test-mcp-token") {
            request.user = {
              id: "user-1",
              realm: "users",
              roles: ["user"],
            };
          }
        },
      });
    }

    const app = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaMcp)
      .with(StreamableHttpMcpTransport)
      .with(McpAuditApp);

    app.store.mut(mcpStreamableHttpOptions, (opt) => ({
      ...opt,
      requireAuth: true,
    }));
    app.inject(RuntimeRulesProvider).options.log = false;
    const violations = app.inject(RuntimeViolationRecorder);
    await app.start();
    started.push(app);

    const hostname = app.inject(NodeHttpServerProvider).hostname;
    const res = await fetch(`${hostname}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-mcp-token",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "ping_tool", arguments: {} },
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result?: unknown; error?: unknown };
    expect(json.error).toBeUndefined();
    expect(json.result).toBeDefined();
    await expect
      .poll(
        async () => (await app.inject(McpAuditApp).audit.findMany({})).length,
      )
      .toBe(1);
    violations.expectNone("security.open-write");
    violations.expectNone();
  });
});
