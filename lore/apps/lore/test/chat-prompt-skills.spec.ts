import {
  ChatAgentRunner,
  ChatHostPreamble,
  ChatMessageController,
  ChatRoomService,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostCommandService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { ChatToolPolicy } from "@lore/core/schemas";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { PromptController, PromptRunService } from "@lore/prompts/api";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Prompts as chat skills (#E202, #Q4901):
 * - First-message preamble lists chat-enabled project prompts via core's
 *   `ChatSkillDirectory` port and instructs calling `prompt_get`.
 * - `prompts.chatSkill = false` opts any prompt out of chat.
 * - Turning `prompts` capability off omits skills and the `prompt_create` rule.
 * - `prompt_create` is card-gated in chat: held behind a confirmation card,
 *   executed after member approval via the one-shot grant, while non-chat job
 *   keys and other `prompt_*` writes stay refused.
 */
describe("prompts as chat skills and card-gated prompt_create (#Q4901)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-chat-prompt-skills-0123456789",
    });
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    await w.repos.hosts.updateById(w.hostId, {
      jobsMaxChatJobs: 4,
      jobsAgentAccounts: true,
      jobsTools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2",
          messages: true,
        },
      ],
    });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        name: "team-claude",
        kind: "api_key",
        secret: "sk-ant-test-key-0123456789",
      },
      w.owner,
    );
  });

  afterEach(async () => {
    await w.stop();
  });

  it("lists chat-enabled prompts in the preamble, respects chatSkill=false, and omits skills when Prompts is off", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const preamble = w.alepha.inject(ChatHostPreamble);

    // Create two custom prompts: one included (default), one opted out.
    const included = await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "release-checklist",
          title: "Release checklist",
          description: "Verify release readiness before tagging.",
          args: [{ name: "quest", type: "quest" }],
          text: "Check {{quest.reference}} before tagging.",
        },
      },
      { user: w.owner },
    );
    expect(included.chatSkill).toBe(true);

    const hidden = await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "internal-cron",
          title: "Internal cron",
          description: "Nightly internal batch job.",
          text: "Run internal batch.",
          chatSkill: false,
        },
      },
      { user: w.owner },
    );
    expect(hidden.chatSkill).toBe(false);

    // Opt a built-in prompt out of chat too.
    const optedOutBuiltin = await prompts.updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "daily-brief" },
        body: { chatSkill: false },
      },
      { user: w.owner },
    );
    expect(optedOutBuiltin.chatSkill).toBe(false);

    const ownerPreamble = await preamble.buildFirstTurnPreamble({
      projectId: w.projectId,
      source: "none",
      user: w.owner,
    });
    expect(ownerPreamble).toContain("## Project skills");
    expect(ownerPreamble).toContain("prompt_get");
    expect(ownerPreamble).toContain(
      "- `release-checklist` (args: quest:quest): Verify release readiness before tagging.",
    );
    expect(ownerPreamble).not.toContain("`internal-cron`");
    expect(ownerPreamble).not.toContain("`daily-brief`");
    expect(ownerPreamble).toContain("prompt_create");

    // A viewer without `prompt:manage` sees the skills index but NOT the `prompt_create` proposal rule.
    const viewerUser = await w.entities.users.create({
      roles: ["user"],
      email: "viewer-skills@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, viewerUser.id, {
      rank: "viewer",
    });
    const viewer: UserAccountToken = {
      id: viewerUser.id,
      roles: ["user"],
      email: viewerUser.email,
    };
    const viewerPreamble = await preamble.buildFirstTurnPreamble({
      projectId: w.projectId,
      source: "none",
      user: viewer,
    });
    expect(viewerPreamble).toContain("## Project skills");
    expect(viewerPreamble).not.toContain(
      "propose saving a reusable prompt with `prompt_create`",
    );

    // Turning Prompts capability off omits both skills index and `prompt_create` rule.
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "prompts" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    const offPreamble = await preamble.buildFirstTurnPreamble({
      projectId: w.projectId,
      source: "none",
      user: w.owner,
    });
    expect(offPreamble).not.toContain("## Project skills");
    expect(offPreamble).not.toContain("`release-checklist`");
    expect(offPreamble).not.toContain(
      "propose saving a reusable prompt with `prompt_create`",
    );
  });

  it("holds prompt_create behind a confirmation card in chat and executes after approval, while refusing non-chat job keys and other prompt writes", async ({
    expect,
  }) => {
    expect(ChatToolPolicy.isExcluded("prompt_create")).toBe(false);
    expect(ChatToolPolicy.needsConfirmation("prompt_create")).toBe(true);
    for (const excluded of [
      "prompt_update",
      "prompt_delete",
      "prompt_duplicate",
      "prompt_pause_all",
      "prompt_resume_all",
    ]) {
      expect(ChatToolPolicy.isExcluded(excluded)).toBe(true);
    }

    const rooms = w.alepha.inject(ChatRoomService);
    const messages = w.alepha.inject(ChatMessageController);
    const prompts = w.alepha.inject(PromptController);
    const general = await rooms.ensureGeneral(w.projectId, w.owner.id);

    // Start a chat session turn so we have a chat-scoped job key.
    await messages.sendChatMessage.run(
      {
        params: { projectId: w.projectId, roomId: general.id },
        body: { body: "@lore save a reusable debug prompt" },
      },
      { user: w.owner },
    );
    await w.alepha.inject(ChatAgentRunner).settled();

    const [chatJob] = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
    });
    expect(chatJob).toBeDefined();
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(chatJob!.id);
    await w.alepha.inject(HostCommandService).ack(w.hostId, {
      id: dispatched.commandId!,
      status: "running",
    });
    const chatKey = await w.keyOf(chatJob!.id);

    const createArgs = {
      project: w.projectId,
      name: "debug-flake",
      title: "Debug flaky test",
      description: "Reproduce and isolate a flaky spec.",
      text: "Reproduce the flaky spec with 5 consecutive runs.",
      source: "read",
    };

    // 1. First MCP call is held on a confirmation card; prompt is NOT created yet.
    const held = await w.mcp(chatKey, "prompt_create", createArgs);
    const heldText = held.result?.content?.[0]?.text ?? "";
    expect(heldText).toContain("confirmation card in Lore");
    await expect(
      prompts.getPrompt.run(
        { params: { projectId: w.projectId, name: "debug-flake" } },
        { user: w.owner },
      ),
    ).rejects.toThrow();

    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { projectId: { eq: w.projectId } },
    });
    expect(pending).toMatchObject({
      tool: "prompt_create",
      status: "pending",
    });

    // 2. Member approves the confirmation card.
    await messages.decideChatAgentCall.run(
      {
        params: {
          projectId: w.projectId,
          roomId: general.id,
          messageId: pending!.messageId,
        },
        body: { decision: "approve" },
      },
      { user: w.owner },
    );

    // 3. Retrying with exact same arguments succeeds through the one-shot grant!
    const created = await w.mcp(chatKey, "prompt_create", createArgs);
    expect(created.result?.isError).not.toBe(true);
    const fetched = await prompts.getPrompt.run(
      { params: { projectId: w.projectId, name: "debug-flake" } },
      { user: w.owner },
    );
    expect(fetched).toMatchObject({
      name: "debug-flake",
      title: "Debug flaky test",
      chatSkill: true,
    });

    // 4. Non-chat prompt job key is STILL refused on `prompt_create`.
    const runOut = await w.alepha
      .inject(PromptRunService)
      .run(w.projectId, w.owner, "weekly-status", {});
    const nonChatKey = await w.keyOf(runOut.jobId!);
    const refused = await w.mcp(nonChatKey, "prompt_create", {
      project: w.projectId,
      name: "blocked-by-job-key",
      text: "Never allowed from a non-chat job.",
    });
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content?.[0]?.text ?? "").toContain(
      "An agent job cannot manage or run prompts",
    );
  });
});
