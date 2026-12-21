import { BotController } from "@lore/chat/api";
import { AgentJobs } from "@lore/core/api";
import { ApiKeyController } from "alepha/api/keys";
import { afterEach, beforeEach, describe, it } from "vitest";

import { type CardWorld, cardWorld } from "./fixtures/cardWorld.ts";

/**
 * `card_show` (#E249, #Q5873): a bot's chat key appends a card to its
 * running answer, stored on `chat_messages.cards` and read back with the
 * message; refused over the format's bounds; always offered in a chat,
 * whatever the bot's `tools`, and hidden from and refused to every other
 * caller.
 */
describe("card_show (#Q5873)", () => {
  let w: CardWorld;

  beforeEach(async () => {
    w = await cardWorld();
  });

  afterEach(async () => {
    await w.stop();
  });

  const text = (it: { result?: { content?: Array<{ text?: string }> } }) =>
    it.result?.content?.[0]?.text ?? "";

  it("stores a valid card on the running answer and reads it back with the message", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore how many quests are open?");
    expect(await w.listTools(token)).toContain("card_show");

    const shown = await w.mcp(token, "card_show", {
      v: 1,
      title: "Open work",
      blocks: [
        { type: "text", text: "Here is where things stand." },
        { type: "ref", kind: "quest", id: "12" },
      ],
    });
    expect(shown.result?.isError).not.toBe(true);
    expect(text(shown)).toContain("Card shown");

    const answer = (await w.messages()).find((it) => it.agent === "lore")!;
    expect(answer.cards).toEqual([
      {
        v: 1,
        title: "Open work",
        blocks: [
          { type: "text", text: "Here is where things stand." },
          { type: "ref", kind: "quest", id: "12" },
        ],
      },
    ]);

    // A card with input tells the bot to end its turn.
    const asked = await w.mcp(token, "card_show", {
      v: 1,
      blocks: [
        {
          type: "actions",
          buttons: [{ label: "Create it", posts: "Create the epic" }],
        },
      ],
    });
    expect(text(asked)).toContain("End your turn now");
  });

  it("refuses an unknown block, and caps an answer at 4 cards and one with input", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore show me");
    const unknown = await w.mcp(token, "card_show", {
      v: 1,
      blocks: [{ type: "html", html: "<b>hi</b>" }],
    });
    expect(unknown.result?.isError).toBe(true);
    expect(text(unknown)).toContain("blocks");

    const ask = {
      v: 1,
      blocks: [{ type: "actions", buttons: [{ label: "Yes", posts: "yes" }] }],
    };
    expect((await w.mcp(token, "card_show", ask)).result?.isError).not.toBe(
      true,
    );
    const second = await w.mcp(token, "card_show", ask);
    expect(second.result?.isError).toBe(true);
    expect(text(second)).toContain("at most one card with input");

    const plain = { v: 1, blocks: [{ type: "text", text: "x" }] };
    for (let i = 0; i < 3; i++) {
      expect((await w.mcp(token, "card_show", plain)).result?.isError).not.toBe(
        true,
      );
    }
    const fifth = await w.mcp(token, "card_show", plain);
    expect(fifth.result?.isError).toBe(true);
    expect(text(fifth)).toContain("at most 4 cards");

    const big = await w.mcp(token, "card_show", {
      v: 1,
      blocks: Array.from({ length: 5 }, () => ({
        type: "text",
        text: "y".repeat(3900),
      })),
    });
    expect(big.result?.isError).toBe(true);
    const answer = (await w.messages()).find((it) => it.agent === "lore")!;
    expect(answer.cards).toHaveLength(4);
  });

  it("is offered to a bot whose tools list narrows its others", async ({
    expect,
  }) => {
    await w.alepha.inject(BotController).createBot.run(
      {
        params: { projectId: w.projectId },
        body: { name: "Planner", prePrompt: "Plan.", tools: ["quest_list"] },
      },
      { user: w.owner },
    );
    const { token } = await w.mention("@planner propose an epic");
    const tools = await w.listTools(token);
    expect(tools).toContain("card_show");
    expect(tools).toContain("quest_list");
    const shown = await w.mcp(token, "card_show", {
      v: 1,
      blocks: [{ type: "text", text: "A plan" }],
    });
    expect(shown.result?.isError).not.toBe(true);
  });

  it("is hidden from and refused to job keys and members' own keys", async ({
    expect,
  }) => {
    const job = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Non-chat job",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "card-test",
    });
    const jobToken = await w.keyOf(job.id);
    expect(await w.listTools(jobToken)).not.toContain("card_show");
    const jobCall = await w.mcp(jobToken, "card_show", {
      v: 1,
      blocks: [{ type: "text", text: "x" }],
    });
    expect(jobCall.result?.isError).toBe(true);
    expect(text(jobCall)).toContain("only available in a chat session");

    const { token: memberToken } = await w.alepha
      .inject(ApiKeyController)
      .createApiKey.run({ body: { name: "member-key" } }, { user: w.owner });
    expect(await w.listTools(memberToken)).not.toContain("card_show");
    const memberCall = await w.mcp(memberToken, "card_show", {
      v: 1,
      blocks: [{ type: "text", text: "x" }],
    });
    expect(memberCall.result?.isError).toBe(true);
    expect(text(memberCall)).toContain("only available in a chat session");
  });
});

/**
 * The text fallback of cards (#E249, #Q5876): a card-only answer is read by
 * the next bot in the room's history, and over MCP as text.
 */
describe("card text fallback (#Q5876)", () => {
  let w: CardWorld;

  beforeEach(async () => {
    w = await cardWorld();
  });

  afterEach(async () => {
    await w.stop();
  });

  const cardOnlyAnswer = () =>
    w.repos.chatMessages.create({
      roomId: w.generalRoomId,
      agent: "lore",
      body: "",
      references: [],
      agentRun: { status: "done", mentionerId: w.owner.id },
      cards: [
        {
          v: 1,
          title: "Proposal",
          blocks: [
            { type: "stat", label: "Open quests", value: 12 },
            {
              type: "actions",
              buttons: [{ label: "Create", posts: "Create the epic" }],
            },
          ],
        },
      ],
    });

  it("keeps a card-only answer in the room history the next bot reads", async ({
    expect,
  }) => {
    await cardOnlyAnswer();
    const { jobId } = await w.mention("@lore what did you propose?");
    const job = await w.repos.jobs.getById(jobId);
    const prompt = job.input.prompt ?? "";
    expect(prompt).toContain("<room-messages>");
    expect(prompt).toContain("Open quests: 12");
    expect(prompt).toContain("1. Create the epic");
  });

  it("answers a card as text over chat_message_list and with the message", async ({
    expect,
  }) => {
    await cardOnlyAnswer();
    const answer = (await w.messages()).find((it) => it.agent === "lore")!;
    expect(answer.cardsText).toBe(
      "[Proposal]\n\nOpen quests: 12\n\n1. Create the epic",
    );
    const { token } = await w.alepha
      .inject(ApiKeyController)
      .createApiKey.run({ body: { name: "member-key" } }, { user: w.owner });
    const listed = await w.mcp(token, "chat_message_list", {
      room: "general",
      project: w.projectId,
    });
    expect(listed.result?.isError).not.toBe(true);
    expect(listed.result?.content?.[0]?.text).toContain("1. Create the epic");
  });
});
