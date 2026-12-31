import {
  BotRunner,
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
import { createTestFolio } from "@lore/remember/testing";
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
 * - A prompt that writes code, or that a job-mode bot runs, is started with
 *   `prompt_run` as a session of its own, never followed in the chat; an
 *   epic the bot files gets its review, then a Start work button (#Q6624).
 * - A prompt that links a rules folio hands its rules to the bot that
 *   follows it (#Q6676).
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
        params: { projectId: w.projectId, name: "weekly-status" },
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
    expect(ownerPreamble).not.toContain("`weekly-status`");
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

  const section = (preamble: string, title: string): string => {
    const at = preamble.indexOf(`## ${title}`);
    if (at < 0) return "";
    const end = preamble.indexOf("\n## ", at + 1);
    return preamble.slice(at, end < 0 ? undefined : end);
  };

  it("starts the prompts that write or have a bot of their own as jobs, and keeps the others as skills (#Q6624)", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    for (const [name, source] of [
      ["release-checklist", "read"],
      ["bump-changelog", "write"],
    ] as const) {
      await prompts.createPrompt.run(
        {
          params: { projectId: w.projectId },
          body: { name, title: name, text: "Do it.", source },
        },
        { user: w.owner },
      );
    }
    const text = await w.alepha
      .inject(ChatHostPreamble)
      .buildFirstTurnPreamble({
        projectId: w.projectId,
        source: "read",
        user: w.owner,
        where: "panel",
      });

    const jobs = section(text, "Prompts that run as sessions of their own");
    expect(jobs).toContain("- `review-epic` (@reviewer; args: epic:epic): ");
    expect(jobs).toContain("- `work-epic` (@worker; args: epic:epic): ");
    expect(jobs).toContain("- `work-quest` (@worker; args: quest:quest): ");
    expect(jobs).toContain("- `bump-changelog` (@runner)");
    expect(jobs).toContain("`prompt_run`");
    expect(jobs).toContain('`set: ["epic=12"]`');
    expect(jobs).not.toContain("`release-checklist`");

    const skills = section(text, "Project skills");
    expect(skills).toContain("- `release-checklist`");
    expect(skills).not.toContain("`work-epic`");
    expect(skills).not.toContain("`review-epic`");
    expect(skills).not.toContain("`bump-changelog`");
  });

  it("has an epic reviewed once filed, waits for it, then offers Start work (#Q6624)", async ({
    expect,
  }) => {
    const preamble = w.alepha.inject(ChatHostPreamble);
    const of = async (
      input: Partial<
        Parameters<ChatHostPreamble["buildFirstTurnPreamble"]>[0]
      > = {},
    ) =>
      section(
        await preamble.buildFirstTurnPreamble({
          projectId: w.projectId,
          source: "read",
          user: w.owner,
          where: "panel",
          ...input,
        }),
        "An epic's review and its work",
      );

    const panel = await of();
    expect(panel).toContain("start `review-epic` on it");
    expect(panel).toContain("`session_wake_on`");
    expect(panel).toContain("`epic_review_answer`");
    expect(panel).toContain('"label": "Start work"');
    expect(panel).toContain("`epic_set_status`");

    // A room is never woken, and neither is a bot without the tool: the
    // review is linked, not waited for.
    const room = await of({ where: "room" });
    expect(room).toContain("start `review-epic` on it");
    expect(room).not.toContain("`session_wake_on`");
    expect(await of({ tools: ["prompt_get", "prompt_run"] })).not.toContain(
      "`session_wake_on`",
    );

    // A bot that cannot start a job is told of none.
    expect(await of({ tools: ["prompt_get"] })).toBe("");

    // Without the review prompt, a filed epic goes straight to the button.
    const prompts = w.alepha.inject(PromptController);
    const hide = (name: string) =>
      prompts.updatePrompt.run(
        {
          params: { projectId: w.projectId, name },
          body: { chatSkill: false },
        },
        { user: w.owner },
      );
    await hide("review-epic");
    const unreviewed = await of();
    expect(unreviewed).not.toContain("`review-epic`");
    expect(unreviewed).toContain('"label": "Start work"');
    await hide("work-epic");
    expect(await of()).toBe("");
  });

  it("keeps a quest asked of a session that writes in that session (#Q6624)", async ({
    expect,
  }) => {
    const preamble = w.alepha.inject(ChatHostPreamble);
    const of = (source: "read" | "write") =>
      preamble.buildFirstTurnPreamble({
        projectId: w.projectId,
        source,
        user: w.owner,
        where: "panel",
      });
    expect(await of("write")).toContain("yours to work in its worktree");
    expect(await of("read")).not.toContain("yours to work in its worktree");
  });

  /**
   * The key of a chat session a member's message started.
   */
  const startChat = async (body: string): Promise<string> => {
    const general = await w.alepha
      .inject(ChatRoomService)
      .ensureGeneral(w.projectId, w.owner.id);
    await w.alepha.inject(ChatMessageController).sendChatMessage.run(
      {
        params: { projectId: w.projectId, roomId: general.id },
        body: { body },
      },
      { user: w.owner },
    );
    await w.alepha.inject(BotRunner).settled();
    const [chatJob] = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
    });
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(chatJob!.id);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: dispatched.commandId!,
      status: "running",
    });
    return await w.keyOf(chatJob!.id);
  };

  it("follows a skill's rules folio, and stops when it cannot be read (#Q6676)", async ({
    expect,
  }) => {
    const folio = await createTestFolio(
      w.alepha,
      await w.entities.projects.getById(w.projectId),
      { title: "Status rules", content: "- Name every release." },
    );
    await w.alepha.inject(PromptController).updatePrompt.run(
      {
        params: { projectId: w.projectId, name: "weekly-status" },
        body: { rules: `#F${folio.shortId}` },
      },
      { user: w.owner },
    );
    const skills = section(
      await w.alepha.inject(ChatHostPreamble).buildFirstTurnPreamble({
        projectId: w.projectId,
        source: "none",
        user: w.owner,
      }),
      "Project skills",
    );
    expect(skills).toContain(
      "follow its `rules.text` as the project's own rules for that prompt, which win",
    );
    expect(skills).toContain("`rules.reason`");
    expect(skills).toContain("do not follow the prompt");

    const chatKey = await startChat("@lore write the weekly status");
    const get = async () =>
      (
        await w.mcp(chatKey, "prompt_get", {
          project: w.projectId,
          name: "weekly-status",
        })
      ).result?.content?.[0]?.text ?? "";
    expect(JSON.parse(await get()).rules).toMatchObject({
      text: "- Name every release.",
    });

    await w.entities.folios.updateById(folio.id, { content: "" });
    const broken = JSON.parse(await get()).rules;
    expect(broken.reason).toContain(`#F${folio.shortId} is empty`);
    expect(broken.text).toBeUndefined();
  });

  it("runs prompt_create from chat with no card, while refusing non-chat job keys (#Q5093)", async ({
    expect,
  }) => {
    expect(
      ChatToolPolicy.needsConfirmation("prompt_create", {
        destructiveHint: false,
      }),
    ).toBe(false);

    const prompts = w.alepha.inject(PromptController);
    const chatKey = await startChat("@lore save a reusable debug prompt");

    const createArgs = {
      project: w.projectId,
      name: "debug-flake",
      title: "Debug flaky test",
      description: "Reproduce and isolate a flaky spec.",
      text: "Reproduce the flaky spec with 5 consecutive runs.",
      source: "read",
    };

    // 1. A bot is trusted: the prompt is saved at once, no card.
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
