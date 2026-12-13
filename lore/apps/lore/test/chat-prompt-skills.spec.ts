import {
  ChatAgentRunner,
  ChatHostPreamble,
  ChatMessageController,
  ChatRoomService,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { ChatToolPolicy } from "@lore/core/schemas";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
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
 * - `prompt_create` runs from chat at once, with no card (#Q5093), while
 *   non-chat job keys and other `prompt_*` writes stay refused.
 */
describe("prompts as chat skills and prompt_create from chat (#Q4901, #Q5093)", () => {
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
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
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

  it("runs prompt_create from chat with no card, while refusing non-chat job keys and other prompt writes (#Q5093)", async ({
    expect,
  }) => {
    expect(ChatToolPolicy.isExcluded("prompt_create")).toBe(false);
    expect(
      ChatToolPolicy.needsConfirmation("prompt_create", {
        destructiveHint: false,
      }),
    ).toBe(false);
    for (const excluded of [
      "prompt_update",
      "prompt_delete",
      "prompt_duplicate",
      "job_freeze",
      "job_unfreeze",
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
    await ackMachineCommand(w.alepha, w.machineId, {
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

    // 1. A chat agent is trusted: the prompt is saved at once, no card.
    const created = await w.mcp(chatKey, "prompt_create", createArgs);
    expect(created.result?.isError).not.toBe(true);
    expect(
      await w.repos.chatPendingCalls.findMany({
        where: { projectId: { eq: w.projectId } },
      }),
    ).toHaveLength(0);
    const fetched = await prompts.getPrompt.run(
      { params: { projectId: w.projectId, name: "debug-flake" } },
      { user: w.owner },
    );
    expect(fetched).toMatchObject({
      name: "debug-flake",
      title: "Debug flaky test",
      chatSkill: true,
    });

    // 2. Non-chat prompt job key is STILL refused on `prompt_create`.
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
