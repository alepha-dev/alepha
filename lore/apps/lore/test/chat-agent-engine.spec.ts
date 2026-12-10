import {
  ChatAgentController,
  ChatAgentEngine,
  ChatAgentService,
} from "@lore/chat/api";
import {
  AgentAccountService,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import { agentSupportsChat } from "@lore/core/schemas";
import { createTestHost } from "@lore/core/testing/hosts";
import { ApiKeyController } from "alepha/api/keys";
import { DatabaseProvider } from "alepha/orm";
import { ValidationError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Chat agent engine configuration and resolution (#E202, #Q4891): host,
 * agent account, model, source defaults (`jobRepositoryOf`), write refusals,
 * `ChatAgentEngine.of`, legacy rows (`source: null`, invalid model), and
 * MCP round-trips.
 */
describe("chat agent engine (#Q4891)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-agent-accounts-0123456789",
    });
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    // Upgrade the default host in the world to advertise chat lane + messaging.
    await w.repos.hosts.updateById(w.hostId, {
      jobsMaxChatJobs: 4,
      jobsSources: true,
      jobsAgentAccounts: true,
      jobsTools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2",
          messages: true,
        },
        {
          name: "copilot",
          kind: "agent",
          found: true,
          version: "1",
          messages: true,
        },
        {
          name: "antigravity",
          kind: "agent",
          found: true,
          version: "1",
          messages: true,
        },
      ],
    });
  });

  afterEach(async () => {
    await w.stop();
  });

  const addAccount = (
    name: string,
    kind: "subscription" | "api_key" | "github_token" = "subscription",
  ) =>
    w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        name,
        kind,
        secret: "secret-token-value-1234",
      },
      w.owner,
    );

  const agents = () => w.alepha.inject(ChatAgentController);
  const engine = () => w.alepha.inject(ChatAgentEngine);

  it("defaults source to read when jobRepositoryOf finds a git remote and none without", async ({
    expect,
  }) => {
    // Project has no repositoryUrl initially -> defaults to "none".
    const { data: noRepoAgent } = await agents().createChatAgent.fetch(
      {
        params: { projectId: w.projectId },
        body: { handle: "norpo", name: "No Repo" },
      },
      { user: w.owner },
    );
    expect(noRepoAgent.source).toBe("none");

    // Non-GitHub SSH git remote works too (`jobRepositoryOf`, #Q4644).
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "git@gitlab.com:acme/app.git",
    });
    const { data: withRepoAgent } = await agents().createChatAgent.fetch(
      {
        params: { projectId: w.projectId },
        body: { handle: "withrepo", name: "With Repo" },
      },
      { user: w.owner },
    );
    expect(withRepoAgent.source).toBe("read");

    // Explicit `source: "none"` is kept even when a git remote is set.
    const { data: explicitNone } = await agents().createChatAgent.fetch(
      {
        params: { projectId: w.projectId },
        body: { handle: "loreonly", name: "Lore Only", source: "none" },
      },
      { user: w.owner },
    );
    expect(explicitNone.source).toBe("none");

    // `write` is refused.
    await expect(
      agents().createChatAgent.fetch(
        {
          params: { projectId: w.projectId },
          body: {
            handle: "writer",
            name: "Writer",
            source: "write" as never,
          },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow();
  });

  it("refuses foreign or outdated hosts, revoked/unsupported accounts, mismatched models and read without repository", async ({
    expect,
  }) => {
    const claude = await addAccount("claude-main", "subscription");
    const copilot = await addAccount("copilot-main", "github_token");
    const revoked = await addAccount("old-claude", "subscription");
    await w.alepha
      .inject(AgentAccountService)
      .revoke(w.projectId, revoked.id, w.owner);

    // Outdated Bay host (jobsMaxChatJobs null).
    const oldHost = await createTestHost(
      w.alepha,
      w.owner,
      { slug: "old-bay" },
      { projectId: w.projectId },
    );
    await w.repos.hosts.updateById(oldHost.id, {
      jobsAllowed: true,
      agentHost: true,
      jobsMaxChatJobs: null as never,
      jobsTools: [{ name: "claude", kind: "agent", found: true, version: "1" }],
    });

    // Foreign host in another project.
    const other = (
      await w.alepha
        .inject(ProjectController)
        .createProject.fetch({ body: { title: "Other" } }, { user: w.owner })
    ).data;
    const foreignHost = await createTestHost(
      w.alepha,
      w.owner,
      { slug: "foreign-host" },
      { projectId: other.id },
    );
    await w.repos.hosts.updateById(foreignHost.id, {
      jobsAllowed: true,
      agentHost: true,
      jobsMaxChatJobs: 4,
    });

    const expectIssue = async (
      body: Record<string, unknown>,
      path: string,
      pattern: RegExp,
    ) => {
      const error = await agents()
        .createChatAgent.fetch(
          {
            params: { projectId: w.projectId },
            body: { handle: "probe", name: "Probe", ...body } as never,
          },
          { user: w.owner },
        )
        .catch((err) => err);
      expect(error).toBeInstanceOf(ValidationError);
      const issue = (error as ValidationError).data.issues?.[0];
      expect(issue?.path).toBe(path);
      expect(issue?.message).toMatch(pattern);
    };

    await expectIssue(
      { host: "foreign-host" },
      "/host",
      /No Agent host "foreign-host"/i,
    );
    await expectIssue({ host: "old-bay" }, "/host", /upgrade Bay on old-bay/i);
    await expectIssue(
      { agentAccount: "old-claude" },
      "/agentAccount",
      /revoked/i,
    );
    await expectIssue(
      { agentAccount: "does-not-exist" },
      "/agentAccount",
      /No agent account/i,
    );
    // Mismatched model for Claude and Copilot.
    await expectIssue(
      { agentAccount: claude.name, model: "gpt-5" },
      "/model",
      /not a claude model/i,
    );
    await expectIssue(
      { agentAccount: copilot.name, model: "claude-opus-5-5" },
      "/model",
      /not a copilot model/i,
    );
    // `source: "read"` without git repository.
    await expectIssue(
      { source: "read" },
      "/source",
      /no configured git repository/i,
    );

    // Host reporting `messages: false` for copilot refuses copilot account.
    await w.repos.hosts.updateById(w.hostId, {
      jobsTools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2",
          messages: true,
        },
        {
          name: "copilot",
          kind: "agent",
          found: true,
          version: "1",
          messages: false,
        },
      ],
    });
    await expectIssue(
      { agentAccount: copilot.name },
      "/agentAccount",
      /does not support chat messages/i,
    );

    // Only session-capable, account-backed agents support chat (Claude & Copilot);
    // Antigravity and unknown agents are refused.
    expect(agentSupportsChat("claude")).toBe(true);
    expect(agentSupportsChat("copilot")).toBe(true);
    expect(agentSupportsChat("antigravity")).toBe(false);
    expect(agentSupportsChat("unknown")).toBe(false);
  });

  it("resolves host, account, model and source in ChatAgentEngine.of for @lore, project agents, and legacy rows", async ({
    expect,
  }) => {
    // No account yet -> structured refusal `no_account`.
    const noAcc = await engine().of(w.projectId);
    expect(noAcc).toMatchObject({ ok: false, code: "no_account" });

    const claude = await addAccount("claude-main", "subscription");
    const copilot = await addAccount("copilot-main", "github_token");

    // `@lore` resolves defaults: Claude account + default host + `source: "none"`.
    const loreNoRepo = await engine().of(w.projectId);
    expect(loreNoRepo).toMatchObject({
      ok: true,
      agent: "claude",
      source: "none",
      host: { id: w.hostId, slug: "agent-1" },
      account: { id: claude.id, name: "claude-main", agent: "claude" },
    });

    // Adding a repository makes `@lore` and legacy `source: null` rows resolve to `read`.
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/app",
    });
    const loreWithRepo = await engine().of(w.projectId);
    expect(loreWithRepo).toMatchObject({ ok: true, source: "read" });

    // Create explicit Copilot agent by slug/name + valid Copilot model.
    const { data: bot } = await agents().createChatAgent.fetch(
      {
        params: { projectId: w.projectId },
        body: {
          handle: "copi",
          name: "Copi",
          host: "agent-1",
          agentAccount: copilot.id,
          model: "claude-sonnet-5.5",
          source: "none",
        },
      },
      { user: w.owner },
    );
    expect(bot).toMatchObject({
      hostId: w.hostId,
      hostSlug: "agent-1",
      agentAccountId: copilot.id,
      agentAccountName: "copilot-main",
      model: "claude-sonnet-5.5",
      source: "none",
    });

    const repo = w.alepha.inject(ChatAgentService);
    const botRow = await w.alepha
      .inject(DatabaseProvider)
      .execute(`SELECT * FROM chat_agents WHERE id = '${bot.id}'`);
    expect(botRow).toHaveLength(1);
    const resolvedBot = await engine().of(w.projectId, {
      hostId: bot.hostId,
      agentAccountId: bot.agentAccountId,
      model: bot.model,
      source: bot.source,
    });
    expect(resolvedBot).toMatchObject({
      ok: true,
      agent: "copilot",
      model: "claude-sonnet-5.5",
      source: "none",
      account: { id: copilot.id, name: "copilot-main", agent: "copilot" },
    });
    expect(repo).toBeDefined();

    // Legacy row with `source: null` and an invalid model.
    const legacyNoSource = await engine().of(w.projectId, {
      source: undefined,
    });
    expect(legacyNoSource).toMatchObject({ ok: true, source: "read" });

    const legacyBadModel = await engine().of(w.projectId, {
      model: "gpt-4o-legacy",
    });
    expect(legacyBadModel).toMatchObject({ ok: false, code: "invalid_model" });

    // Offline host refusal.
    await w.repos.hosts.updateById(w.hostId, {
      offlineSince: "2026-12-10T00:00:00.000Z",
    });
    expect(await engine().of(w.projectId)).toMatchObject({
      ok: false,
      code: "host_offline",
    });

    // Outdated Bay refusal.
    await w.repos.hosts.updateById(w.hostId, {
      offlineSince: null as never,
      jobsMaxChatJobs: null as never,
    });
    expect(await engine().of(w.projectId)).toMatchObject({
      ok: false,
      code: "bay_needs_upgrade",
    });
  });

  it("supports host, agent_account, model and source on MCP chat_agent_* tools", async ({
    expect,
  }) => {
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/app",
    });
    const copilot = await addAccount("copilot-main", "github_token");
    const key = await w.alepha
      .inject(ApiKeyController)
      .createApiKey.fetch(
        { body: { name: "mcp chat agent" } },
        { user: w.owner },
      );
    const token = key.data.token;

    const created = await w.mcp(token, "chat_agent_create", {
      project: w.projectId,
      handle: "triage",
      name: "Triage",
      host: "agent-1",
      agent_account: copilot.name,
      model: "claude-sonnet-5.5",
      source: "read",
    });
    const createdText = created.result?.content?.[0]?.text ?? "";
    const parsed = JSON.parse(createdText);
    expect(parsed).toMatchObject({
      handle: "triage",
      host: "agent-1",
      host_id: w.hostId,
      agent_account: "copilot-main",
      agent_account_id: copilot.id,
      model: "claude-sonnet-5.5",
      source: "read",
    });

    // Clear host, account and model back to defaults via empty strings.
    const updated = await w.mcp(token, "chat_agent_update", {
      project: w.projectId,
      handle: "triage",
      host: "",
      agent_account: "",
      model: "",
      source: "none",
    });
    const updatedParsed = JSON.parse(updated.result?.content?.[0]?.text ?? "");
    expect(updatedParsed.host).toBeUndefined();
    expect(updatedParsed.agent_account).toBeUndefined();
    expect(updatedParsed.model).toBeUndefined();
    expect(updatedParsed.source).toBe("none");
  });
});
