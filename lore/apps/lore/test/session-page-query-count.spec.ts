import { BotEngine, ChatAssistantController } from "@lore/chat/api";
import {
  AgentAccountService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { createTestMachine, setTestRunners } from "@lore/core/testing/machines";
import { PromptController } from "@lore/prompts/api";
import { OrmRuntimeRules } from "alepha/orm";
import { AlephaReactRouter } from "alepha/react/router";
import { JwtProvider, SecurityProvider } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";
import { StatementCounter } from "./fixtures/StatementCounter.ts";

/**
 * What opening a session costs (#Q6841): its two reads each loaded the
 * project's machines twice and the agent account once per machine, and the
 * page passed the limit of `db.too-many-queries`, 60.
 */
describe("the queries of a session page", () => {
  const API = "/api/projects/:projectId/chat/assistant";
  let w: AutomationWorld;
  let assistant: ChatAssistantController;
  let counter: StatementCounter;
  let slug: string;
  let accountId: string;

  const RUNNERS = {
    lanes: { write: 1, read: 1, chat: 8 },
    tools: [
      {
        name: "claude",
        kind: "agent" as const,
        found: true,
        version: "2",
        messages: true,
      },
    ],
  };

  beforeEach(async () => {
    w = await automationWorld(
      { APP_SECRET: "test-secret-for-the-session-page-spec-0123456789" },
      (alepha) => {
        alepha.with({ provide: OrmRuntimeRules, use: StatementCounter });
        alepha.with(AlephaReactRouter);
      },
      ["api", "mcp", "web", "routes"],
    );
    assistant = w.alepha.inject(ChatAssistantController);
    counter = w.alepha.inject(StatementCounter);
    await setTestRunners(w.alepha, w.machineId, RUNNERS);
    accountId = (
      await w.alepha.inject(AgentAccountService).create(
        w.projectId,
        {
          agent: "claude",
          kind: "subscription",
          name: "Work Claude",
          secret: "sk-ant-oat01-test-key-0123456789",
        },
        w.owner,
      )
    ).id;
    for (const key of ["plan", "remember", "build", "ship", "chat"] as const) {
      await w.alepha
        .inject(ProjectCapabilityController)
        .setCapability.run(
          { params: { projectId: w.projectId, key }, body: { enabled: true } },
          { user: w.owner },
        );
    }
    slug = (await w.repos.projects.getById(w.projectId)).slug!;
  });

  afterEach(async () => {
    await w.stop();
  });

  /**
   * Three more machines beside the world's: four in all.
   */
  const addMachines = async () => {
    for (const name of ["agent-2", "agent-3", "agent-4"]) {
      await createTestMachine(w.alepha, {
        slug: name,
        projectId: w.projectId,
        createdBy: w.owner.id,
        runners: RUNNERS,
      });
    }
  };

  const params = () => ({ projectId: w.projectId });

  const calls = {
    status: () =>
      assistant.getAssistantStatus.fetch(
        { params: params() },
        { user: w.owner },
      ),
    session: (roomId?: string) =>
      assistant.getAssistantSession.fetch(
        { params: params(), query: roomId ? { roomId } : {} },
        { user: w.owner },
      ),
    message: (roomId?: string) =>
      assistant.sendAssistantMessage.fetch(
        {
          params: params(),
          body: { body: "Hello", ...(roomId ? { roomId } : {}) },
        },
        { user: w.owner },
      ),
  };

  /**
   * The statements of one call, by shape, once its caches are warm.
   */
  const shapesOf = async (call: () => Promise<unknown>, path: string) => {
    await call();
    counter.reset();
    await call();
    return counter.shapes(`${API}${path}`);
  };

  const totalOf = (shapes: Record<string, number>) =>
    Object.values(shapes).reduce((sum, it) => sum + it, 0);

  const render = async (roomId: string) => {
    const jwt = w.alepha.inject(JwtProvider);
    const token = await jwt.create(
      { sub: w.owner.id, roles: w.owner.roles },
      w.alepha.inject(SecurityProvider).getRealms()[0]?.name,
      { header: { typ: jwt.accessTokenTyp } },
    );
    const read = async () => {
      const response = await fetch(`${w.baseUrl}/${slug}/sessions/${roomId}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      return await response.text();
    };
    await read();
    counter.reset();
    const html = await read();
    const route = "/:projectSlug/sessions/:conversationId";
    return { html, count: counter.count(route), shapes: counter.shapes(route) };
  };
  it("read the machines once each, whatever their number", async ({
    expect,
  }) => {
    const reads = {
      status: () => shapesOf(calls.status, "/status"),
      session: () => shapesOf(() => calls.session(), "/session"),
      message: () => shapesOf(() => calls.message(), "/send"),
    };
    const one = {
      status: await reads.status(),
      session: await reads.session(),
      message: await reads.message(),
    };
    await addMachines();
    for (const key of ["status", "session", "message"] as const) {
      const four = await reads[key]();
      expect(four, key).toEqual(one[key]);
    }
    for (const shapes of [one.status, one.session]) {
      expect(shapes["select machine_projects"]).toBe(1);
      expect(shapes["select machines"]).toBe(1);
      expect(shapes["select machine_inventories"]).toBe(1);
      expect(shapes["select machine_commands"]).toBe(1);
      expect(shapes["select accounts"]).toBe(1);
    }
    expect(totalOf(one.status), JSON.stringify(one.status)).toBe(9);
    expect(totalOf(one.session), JSON.stringify(one.session)).toBe(15);
  });

  it("stay well under the limit when a bot's or a job's session is opened directly, with four machines", async ({
    expect,
  }) => {
    await addMachines();
    const { roomId } = (await calls.message()).data;
    await w.controller.createPrompt.run(
      {
        params: params(),
        body: { name: "fix", title: "Fix", text: "Fix it." },
      },
      { user: w.owner },
    );
    const run = await w.alepha
      .inject(PromptController)
      .runPrompt.run(
        { params: { ...params(), name: "fix" }, body: {} },
        { user: w.owner },
      );

    const bot = await render(roomId);
    expect(bot.html).toContain(roomId);
    expect(bot.html).not.toContain('"error":{');
    expect(bot.count, JSON.stringify(bot.shapes)).toBeLessThanOrEqual(49);

    const job = await render(run.roomId!);
    expect(job.html).toContain(run.jobId!);
    expect(job.html).not.toContain('"error":{');
    expect(job.count, JSON.stringify(job.shapes)).toBeLessThanOrEqual(41);
  });

  describe("the refusals of the engine, the account read once", () => {
    const refusalOf = async (
      bot?: Parameters<BotEngine["of"]>[1],
      hostId?: string,
    ) => {
      const result = await w.alepha
        .inject(BotEngine)
        .of(w.projectId, bot, hostId);
      return result.ok
        ? "ok"
        : [result.code, result.host?.slug, result.reason].join(" | ");
    };
    const offline = async (slugs: string[]) => {
      for (const row of await w.repos.machines.findMany({
        where: { slug: { inArray: slugs } },
      })) {
        await w.repos.machines.updateById(row.id, {
          offlineSince: new Date().toISOString(),
        });
      }
    };

    it("name the account on the first machine that could run it", async ({
      expect,
    }) => {
      await addMachines();
      await offline(["agent-1"]);
      const first = `Agent host "agent-1" is offline right now: start it again, or choose another machine.`;
      const gone = { agentAccountId: "00000000-0000-4000-8000-0000000000ff" };
      const message =
        "This agent's configured agent account is no longer available to the project.";
      // The first refusal wins over the pool, and a machine's comes before
      // the account's.
      expect(await refusalOf(gone)).toBe(`host_offline | agent-1 | ${first}`);
      const second = (await w.repos.machines.findOne({
        where: { slug: { eq: "agent-2" } },
      }))!;
      expect(await refusalOf(gone, second.id)).toBe(
        `account_not_found | agent-2 | ${message}`,
      );
      expect(await refusalOf(gone, w.machineId)).toBe(
        `host_offline | agent-1 | ${first}`,
      );
      expect(await refusalOf({ agentAccountId: accountId })).toBe("ok");
    });

    it("say a revoked account, and no account at all", async ({ expect }) => {
      await addMachines();
      await w.alepha
        .inject(AgentAccountService)
        .revoke(w.projectId, accountId, w.owner);
      expect(await refusalOf({ agentAccountId: accountId })).toBe(
        'account_revoked | agent-1 | The agent account "Work Claude" is revoked: pick another one.',
      );
      expect(await refusalOf()).toBe(
        `no_account | agent-1 | This project has no default agent account for chat: add a ${BotEngine.supportedAgentNames()} account in Settings > Accounts or sign in a host agent.`,
      );
    });

    it("keep the ones after the account", async ({ expect }) => {
      expect(
        await refusalOf({ agentAccountId: accountId, model: "gpt-5" }),
      ).toBe(
        'invalid_model | agent-1 | The model "gpt-5" does not belong to claude: pick one of its models or clear it to use the default.',
      );
      expect(await refusalOf({ agent: "codex" })).toMatch(
        /^(agent_missing_on_host|unsupported_agent) \| agent-1 \| /,
      );
      expect(await refusalOf(undefined, accountId)).toBe(
        "host_not_found |  | The machine picked for this session is not one this project may use: start a new session on another machine.",
      );
    });
  });
});
