import { HostJobService, MachineCommandTransport } from "@lore/core/api";
import {
  hostJobLogs,
  hostJobs,
  type Machine,
  machineCommands,
} from "@lore/core/schemas";
import { CoreTestEntities } from "@lore/core/testing";
import {
  ackMachineCommand,
  createTestMachine,
} from "@lore/core/testing/machines";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import { AlephaApiUsers, users } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";
import { bootLore } from "./fixtures/bootLore.ts";

class NoopTransport extends MachineCommandTransport {
  override async push(
    _machine: Machine,
    _frame: Parameters<MachineCommandTransport["push"]>[1],
  ): Promise<boolean> {
    return true;
  }
}

class Repos {
  users = $repository(users);
  jobs = $repository(hostJobs);
  logs = $repository(hostJobLogs);
  commands = $repository(machineCommands);
}

interface JobGetMcpResponse {
  jsonrpc: string;
  id: number;
  error?: { code: number; message: string };
  result?: {
    isError?: boolean;
    content?: Array<{ type: string; text: string }>;
    structuredContent?: {
      id: string;
      stdout?: string;
      stderr?: string;
      next?: { stdout: number; stderr: number };
      more?: boolean;
    };
  };
}

describe("JobTools.job_get bounded log pagination (#Q5535)", () => {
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
    alepha.with({ provide: MachineCommandTransport, use: NoopTransport });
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
    await registerTestMachines(alepha);
    await alepha.start();

    const rules = alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;

    const user = await repos.users.create({
      username: "job-mcp-owner",
      email: "job-mcp-owner@example.app",
      roles: ["user"],
    });
    const owner: UserAccountToken = { id: user.id, roles: ["user"] };
    const keyRes = await alepha
      .inject(ApiKeyController)
      .createApiKey.fetch(
        { body: { name: "MCP Job Log Key" } },
        { user: owner },
      );
    const machine = await createTestMachine(alepha, {
      slug: "agent-mcp-1",
      createdBy: user.id,
    });
    const service = alepha.inject(HostJobService);
    const server = alepha.inject(NodeHttpServerProvider);
    const baseUrl = server.hostname;

    const callJobGet = async (args: Record<string, unknown>) => {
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
          params: { name: "job_get", arguments: args },
        }),
      });
      const body = (await response.json()) as JobGetMcpResponse;
      return { status: response.status, body };
    };

    return {
      alepha,
      repos,
      violations,
      service,
      machine,
      user,
      callJobGet,
    };
  };

  it("paginates a >5 MB NDJSON job log (live and archived) over POST /mcp without response.too-large", async ({
    expect,
  }) => {
    const w = await setup();

    const job = await w.service.start({
      projectId: w.machine.projectId,
      machineId: w.machine.id,
      kind: "agent",
      input: {
        workspace: "triage",
        prompt: "Inspect logs.",
        timeoutSeconds: 900,
        hostLogin: true,
      },
      startedBy: w.user.id,
    });
    const row = await w.repos.jobs.getOne({ where: { id: { eq: job.id } } });

    // >5.5 MB realistic NDJSON log with quotes, escapes, and multi-byte emoji.
    const line = `${JSON.stringify({
      type: "assistant",
      message: {
        content: [
          {
            type: "text",
            text: `mcp-chunk 🚀🔥 "escaped" \\path ${"a".repeat(3800)}`,
          },
        ],
      },
    })}\n`;
    const frameBody = line.repeat(4);
    const stdoutRows: Array<{
      jobId: string;
      stream: "stdout";
      offset: number;
      data: string;
    }> = [];
    const expectedParts: string[] = [];
    let offset = 0;
    for (let i = 0; i < 380; i += 1) {
      stdoutRows.push({
        jobId: job.id,
        stream: "stdout",
        offset,
        data: frameBody,
      });
      expectedParts.push(frameBody);
      offset += Buffer.byteLength(frameBody);
    }
    const expectedStdout = expectedParts.join("");
    const expectedStderr = "stderr-mcp 🚀\n".repeat(400);
    expect(Buffer.byteLength(expectedStdout)).toBeGreaterThan(5 * 1024 * 1024);

    for (let i = 0; i < stdoutRows.length; i += 100) {
      await w.repos.logs.createMany(stdoutRows.slice(i, i + 100));
    }
    await w.repos.logs.create({
      jobId: job.id,
      stream: "stderr",
      offset: 0,
      data: expectedStderr,
    });

    const drainOverMcp = async () => {
      let stdout = "";
      let stderr = "";
      let afterStdout: number | undefined;
      let afterStderr: number | undefined;
      let chunks = 0;
      for (;;) {
        const res = await w.callJobGet({
          id: job.id,
          log: true,
          ...(afterStdout !== undefined ? { after_stdout: afterStdout } : {}),
          ...(afterStderr !== undefined ? { after_stderr: afterStderr } : {}),
        });
        expect(res.status).toBe(200);
        expect(res.body.error).toBeUndefined();
        expect(res.body.result?.isError).not.toBe(true);
        const data = res.body.result?.structuredContent;
        expect(data).toBeDefined();
        expect(data?.stdout).not.toContain("\ufffd");
        expect(data?.stderr).not.toContain("\ufffd");
        chunks += 1;
        stdout += data?.stdout ?? "";
        stderr += data?.stderr ?? "";
        const next = data?.next;
        expect(next).toBeDefined();
        afterStdout = next?.stdout;
        afterStderr = next?.stderr;
        if (!data?.more) break;
      }
      return { stdout, stderr, chunks };
    };

    // 1) Unarchived live >5.5 MB log via POST /mcp job_get.
    w.violations.clear();
    const live = await drainOverMcp();
    w.violations.expectNone("response.too-large");
    expect(live.chunks).toBeGreaterThan(8);
    expect(live.stdout).toBe(expectedStdout);
    expect(live.stderr).toBe(expectedStderr);

    // 2) Archived >5.5 MB log via POST /mcp job_get.
    await ackMachineCommand(w.alepha, w.machine.id, {
      id: row.commandId as string,
      status: "done",
    });
    w.violations.clear();
    const archived = await drainOverMcp();
    w.violations.expectNone("response.too-large");
    expect(archived.chunks).toBeGreaterThan(8);
    expect(archived.stdout).toBe(expectedStdout);
    expect(archived.stderr).toBe(expectedStderr);
  });

  it("handles omitted log, implicit after_stdout/after_stderr, and explicit log: false", async ({
    expect,
  }) => {
    const w = await setup();

    const job = await w.service.start({
      projectId: w.machine.projectId,
      machineId: w.machine.id,
      kind: "agent",
      input: {
        workspace: "triage",
        prompt: "Short log.",
        timeoutSeconds: 900,
        hostLogin: true,
      },
      startedBy: w.user.id,
    });
    await w.repos.logs.create({
      jobId: job.id,
      stream: "stdout",
      offset: 0,
      data: "hello world\n",
    });
    await w.repos.logs.create({
      jobId: job.id,
      stream: "stderr",
      offset: 0,
      data: "warn line\n",
    });

    // Without log or offsets: omits log fields.
    const plain = await w.callJobGet({ id: job.id });
    expect(plain.body.result?.structuredContent?.stdout).toBeUndefined();
    expect(plain.body.result?.structuredContent?.next).toBeUndefined();
    expect(plain.body.result?.structuredContent?.more).toBeUndefined();

    // Passing after_stdout / after_stderr implies log: true.
    const resumed = await w.callJobGet({
      id: job.id,
      after_stdout: 6,
      after_stderr: 5,
    });
    expect(resumed.body.result?.structuredContent).toMatchObject({
      stdout: "world\n",
      stderr: "line\n",
      next: { stdout: 12, stderr: 10 },
      more: false,
    });

    // Explicit log: false suppresses log even when offsets are provided.
    const suppressed = await w.callJobGet({
      id: job.id,
      log: false,
      after_stdout: 6,
    });
    expect(suppressed.body.result?.structuredContent?.stdout).toBeUndefined();
    expect(suppressed.body.result?.structuredContent?.next).toBeUndefined();
  });
});
