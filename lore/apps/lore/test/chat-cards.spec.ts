import {
  BotController,
  BotRunner,
  ChatAssistantController,
  ChatMessageController,
} from "@lore/chat/api";
import { AgentJobs } from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { ApiKeyController } from "alepha/api/keys";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
      title: "Create the epic?",
      blocks: [
        {
          type: "actions",
          buttons: [{ label: "Create it", posts: "Create the epic" }],
        },
      ],
    });
    expect(text(asked)).toContain("Your turn ends here");
  });

  it("refuses buttons without the question they answer, and says to write it (#Q6654)", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore show me");
    const blocks = [
      { type: "actions", buttons: [{ label: "Yes", posts: "yes" }] },
    ];
    for (const card of [
      { v: 1, blocks },
      { v: 1, title: "  ", blocks },
    ]) {
      const refused = await w.mcp(token, "card_show", card);
      expect(refused.result?.isError).toBe(true);
      expect(text(refused)).toContain("Write the question in `title`");
    }
    const answer = (await w.messages()).find((it) => it.agent === "lore")!;
    expect(answer.cards ?? []).toEqual([]);

    // A choice carries its own question.
    const choice = await w.mcp(token, "card_show", {
      v: 1,
      blocks: [
        {
          type: "choice",
          label: "Which release?",
          options: [{ label: "1.0" }, { label: "1.1" }],
        },
      ],
    });
    expect(choice.result?.isError).not.toBe(true);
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
      title: "Shall I?",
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
            {
              type: "stat",
              label: "Open quests",
              value: 12,
              source: { tool: "quest_list" },
            },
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
      "[Proposal]\n\nOpen quests: 12\n(from quest_list)\n\n1. Create the epic",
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

/**
 * Card input (#E249, #Q5872): only the mentioner answers, once, and the
 * answer is posted as their next message to the bot, which starts its next
 * turn; a typed reply to the bot answers its open card too.
 */
describe("card input (#Q5872)", () => {
  let w: CardWorld;

  beforeEach(async () => {
    w = await cardWorld();
  });

  afterEach(async () => {
    await w.stop();
  });

  const ask = {
    v: 1,
    title: "Create the epic Member onboarding v2?",
    blocks: [
      { type: "text", text: "Four quests, in this order." },
      {
        type: "actions",
        buttons: [
          { label: "Create it", posts: "Create the epic" },
          { label: "Not now", posts: "Not now" },
        ],
      },
    ],
  };

  /**
   * The bot shows `card` and its turn ends, as the host would end it.
   */
  const askedAndDone = async (card: object = ask) => {
    const { token } = await w.mention("@lore plan member onboarding");
    const shown = await w.mcp(token, "card_show", card);
    expect(shown.result?.isError).not.toBe(true);
    const answer = (await w.messages()).find((it) => it.agent === "lore")!;
    const row = await w.repos.chatMessages.getById(answer.id);
    await w.repos.chatMessages.updateById(answer.id, {
      body: "Here is the plan.",
      agentRun: { ...row.agentRun!, status: "done" },
    });
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: w.generalRoomId } },
    });
    await w.repos.chatSessions.updateById(session!.id, {
      activeAnswerId: null as never,
    });
    return answer.id;
  };

  const answer = (
    messageId: string,
    body: Record<string, unknown>,
    user = w.owner,
  ) =>
    w.alepha.inject(ChatMessageController).answerChatCard.fetch(
      {
        params: {
          projectId: w.projectId,
          roomId: w.generalRoomId,
          messageId,
          index: 0,
        },
        body,
      },
      { user },
    );

  it("records a click once and posts it to the bot as the member's message, starting its next turn", async ({
    expect,
  }) => {
    const messageId = await askedAndDone();
    const answered = (await answer(messageId, { posts: "Create the epic" }))
      .data;
    expect(answered.cards?.[0]?.answer).toMatchObject({
      by: w.owner.id,
      value: { posts: "Create the epic" },
    });
    await w.alepha.inject(BotRunner).settled();
    const messages = await w.messages();
    const posted = messages.find(
      (it) => it.authorId === w.owner.id && it.body === "@lore Create the epic",
    );
    expect(posted).toBeDefined();
    // The next turn: a new running answer after the member's message.
    const next = messages.at(-1)!;
    expect(next.agent).toBe("lore");
    expect(next.id > posted!.id).toBe(true);
    expect(next.agentRun?.status).toBe("running");

    // Answered once: a second click is a conflict, and posts nothing.
    await expect(answer(messageId, { posts: "Not now" })).rejects.toThrow();
    const after = await w.messages();
    expect(after.filter((it) => it.body === "@lore Not now")).toHaveLength(0);
    expect(
      after.find((it) => it.id === messageId)!.cards![0]!.answer!.value,
    ).toEqual({ posts: "Create the epic" });
  });

  it("posts one mention when a button's text names the bot already, in any case (#Q5908)", async ({
    expect,
  }) => {
    const named = (posts: string) => ({
      v: 1,
      title: "Create the epic?",
      blocks: [{ type: "actions", buttons: [{ label: "Create it", posts }] }],
    });
    const messageId = await askedAndDone(named("@Lore, create the epic"));
    const card = (await w.repos.chatMessages.getById(messageId)).cards![0]!;
    // The card's own note says what the button does, not whom it names.
    expect(card.blocks[0]!.buttons).toEqual([
      { label: "Create it", posts: "create the epic" },
    ]);
    await answer(messageId, { posts: "create the epic" });
    await w.alepha.inject(BotRunner).settled();
    expect(
      (await w.messages()).filter((it) => it.body === "@lore create the epic"),
    ).toHaveLength(1);
  });

  it("leaves a mention that is part of the button's sentence (#Q5908)", async ({
    expect,
  }) => {
    const posts = "@lore's queue: retry it";
    const messageId = await askedAndDone({
      v: 1,
      title: "Retry the job?",
      blocks: [{ type: "actions", buttons: [{ label: "Retry", posts }] }],
    });
    await answer(messageId, { posts });
    await w.alepha.inject(BotRunner).settled();
    expect((await w.messages()).map((it) => it.body)).toContain(posts);
  });

  it("adds no mention to one stored with a card before (#Q5908)", async ({
    expect,
  }) => {
    const messageId = await askedAndDone();
    await w.repos.chatMessages.updateById(messageId, {
      cards: [
        {
          v: 1,
          blocks: [
            {
              type: "actions",
              buttons: [
                { label: "Create it", posts: "@LORE create the epic" },
                { label: "Ask the owner", posts: "@lore-owner decides" },
              ],
            },
          ],
        },
      ],
    });
    await answer(messageId, { posts: "@LORE create the epic" });
    await w.alepha.inject(BotRunner).settled();
    const bodies = (await w.messages()).map((it) => it.body);
    expect(bodies).toContain("@LORE create the epic");
    expect(bodies.filter((it) => /@lore\s+@lore/i.test(it))).toEqual([]);
  });

  it("refuses another member, and a value the card does not offer", async ({
    expect,
  }) => {
    const messageId = await askedAndDone();
    const other = await w.entities.users.create({
      roles: ["user"],
      email: "teammate@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, other.id, {
      rank: "member",
    });
    await expect(
      answer(
        messageId,
        { posts: "Create the epic" },
        { id: other.id, roles: ["user"] },
      ),
    ).rejects.toThrow(/Only the member who asked/);
    await expect(answer(messageId, { posts: "Delete it" })).rejects.toThrow(
      /buttons/,
    );
    const card = (await w.messages()).find((it) => it.id === messageId)!
      .cards![0]!;
    expect(card.answer).toBeUndefined();
  });

  it("refuses an answer while the bot's turn still runs, and keeps the card open", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore plan member onboarding");
    await w.mcp(token, "card_show", ask);
    const running = (await w.messages()).find((it) => it.agent === "lore")!;
    expect(running.agentRun?.status).toBe("running");
    await expect(
      answer(running.id, { posts: "Create the epic" }),
    ).rejects.toThrow(/still answering/);
    const after = (await w.messages()).find((it) => it.id === running.id)!;
    expect(after.cards?.[0]?.answer).toBeUndefined();
    expect(
      await w.repos.chatCardAnswers.count({ messageId: { eq: running.id } }),
    ).toBe(0);
  });

  it("answers the open card with the member's own words when the reply names no button", async ({
    expect,
  }) => {
    const older = await askedAndDone();
    await w.mention("@lore and the release?");
    const card = (await w.messages()).find((it) => it.id === older)!.cards![0]!;
    expect(card.answer?.value).toEqual({ text: "and the release?" });
  });

  it("opens the card again when its answer could not be posted (#Q5995)", async ({
    expect,
  }) => {
    const messageId = await askedAndDone();
    await w.repos.chatRooms.updateById(w.generalRoomId, {
      archivedAt: new Date(0).toISOString(),
    });
    await expect(
      answer(messageId, { posts: "Create the epic" }),
    ).rejects.toThrow();
    const kept = await w.repos.chatMessages.getById(messageId);
    expect(kept.cards![0]!.answer).toBeUndefined();

    await w.repos.chatRooms.updateById(w.generalRoomId, {
      archivedAt: null as never,
    });
    const answered = await answer(messageId, { posts: "Create the epic" });
    expect(answered.data.cards![0]!.answer?.value).toEqual({
      posts: "Create the epic",
    });
    await w.alepha.inject(BotRunner).settled();
    expect(
      (await w.messages()).filter((it) => it.body === "@lore Create the epic"),
    ).toHaveLength(1);
  });

  it("answers once under two concurrent clicks", async ({ expect }) => {
    const messageId = await askedAndDone();
    const results = await Promise.allSettled([
      answer(messageId, { posts: "Create the epic" }),
      answer(messageId, { posts: "Not now" }),
    ]);
    expect(results.filter((it) => it.status === "fulfilled")).toHaveLength(1);
    await w.alepha.inject(BotRunner).settled();
    const posted = (await w.messages()).filter(
      (it) =>
        it.body === "@lore Create the epic" || it.body === "@lore Not now",
    );
    expect(posted).toHaveLength(1);
    expect(
      await w.repos.chatCardAnswers.count({ messageId: { eq: messageId } }),
    ).toBe(1);
  });

  it("answers an open card by a typed reply to the bot, by number or as text", async ({
    expect,
  }) => {
    const messageId = await askedAndDone();
    await w.alepha.inject(ChatMessageController).sendChatMessage.run(
      {
        params: { projectId: w.projectId, roomId: w.generalRoomId },
        body: { body: "@lore 2" },
      },
      { user: w.owner },
    );
    await w.alepha.inject(BotRunner).settled();
    const card = (await w.messages()).find((it) => it.id === messageId)!
      .cards![0]!;
    expect(card.answer?.value).toEqual({ posts: "Not now" });
  });

  it("checks a form's fields and posts them as label: value lines", async ({
    expect,
  }) => {
    const messageId = await askedAndDone({
      v: 1,
      blocks: [
        {
          type: "form",
          fields: [
            { name: "title", label: "Title", required: true },
            { name: "size", label: "Size", input: "number" },
          ],
        },
      ],
    });
    await expect(answer(messageId, { values: { size: "3" } })).rejects.toThrow(
      /Title is required/,
    );
    await expect(
      answer(messageId, { values: { title: "Onboarding", size: "big" } }),
    ).rejects.toThrow(/Size is a number/);
    const answered = (
      await answer(messageId, { values: { title: "Onboarding", size: "3" } })
    ).data;
    expect(answered.cards?.[0]?.answer?.value).toEqual({
      values: { title: "Onboarding", size: 3 },
    });
    await w.alepha.inject(BotRunner).settled();
    expect(
      (await w.messages()).some(
        (it) => it.body === "@lore Title: Onboarding\nSize: 3",
      ),
    ).toBe(true);
  });
});

/**
 * Card sources (#E249, #Q5875): a stat, table or chart names where its
 * figures come from; a `{ tool }` source must be a Lore tool the bot called
 * in the running turn, which the session records and resets per turn.
 */
describe("card sources (#Q5875)", () => {
  let w: CardWorld;

  beforeEach(async () => {
    w = await cardWorld();
  });

  afterEach(async () => {
    await w.stop();
  });

  const chart = (source: object) => ({
    v: 1,
    blocks: [
      {
        type: "chart",
        kind: "bar",
        labels: ["todo", "done"],
        series: [{ name: "Quests", values: [4, 2] }],
        source,
      },
    ],
  });
  const text = (it: { result?: { content?: Array<{ text?: string }> } }) =>
    it.result?.content?.[0]?.text ?? "";

  it("refuses a tool source the bot did not call this turn, and accepts it once called", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore chart the quests");
    const early = await w.mcp(
      token,
      "card_show",
      chart({ tool: "quest_list" }),
    );
    expect(early.result?.isError).toBe(true);
    expect(text(early)).toContain(
      "blocks[0].source: you did not call quest_list in this turn",
    );

    const listed = await w.mcp(token, "quest_list", { project: w.projectId });
    expect(listed.result?.isError).not.toBe(true);
    const answer = (await w.messages()).find((it) => it.agent === "lore")!;
    const calls = await w.repos.chatTurnCalls.findMany({
      where: { answerId: { eq: answer.id } },
    });
    expect(calls.map((it) => it.tool)).toEqual(["quest_list"]);

    const shown = await w.mcp(
      token,
      "card_show",
      chart({ tool: "quest_list" }),
    );
    expect(shown.result?.isError).not.toBe(true);
  });

  it("accepts an unverified source, and refuses no source at all", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore chart the CI timings");
    const unverified = await w.mcp(
      token,
      "card_show",
      chart({ unverified: "gh run list" }),
    );
    expect(unverified.result?.isError).not.toBe(true);
    const none = await w.mcp(token, "card_show", {
      v: 1,
      blocks: [{ type: "stat", label: "Runs", value: 3 }],
    });
    expect(none.result?.isError).toBe(true);
    const answer = (await w.messages()).find((it) => it.agent === "lore")!;
    expect(answer.cards).toHaveLength(1);
    expect(answer.cardsText).toContain("not verified by Lore");
  });

  it("forgets the calls of a turn when the next one starts, and never counts a refused call", async ({
    expect,
  }) => {
    const { token } = await w.mention("@lore first");
    await w.mcp(token, "quest_list", { project: w.projectId });
    // A call the key refuses never ran: not counted.
    const refused = await w.mcp(token, "quest_get", {
      project: w.projectId + 1000,
      shortId: 1,
    });
    expect(refused.result?.isError).toBe(true);
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: w.generalRoomId } },
    });
    const firstAnswer = session!.activeAnswerId!;
    expect(
      (
        await w.repos.chatTurnCalls.findMany({
          where: { answerId: { eq: firstAnswer } },
        })
      ).map((it) => it.tool),
    ).toEqual(["quest_list"]);
    const row = await w.repos.chatMessages.getById(firstAnswer);
    await w.repos.chatMessages.updateById(firstAnswer, {
      body: "Done.",
      agentRun: { ...row.agentRun!, status: "done" },
    });
    await w.repos.chatSessions.updateById(session!.id, {
      activeAnswerId: null as never,
    });
    const { token: second } = await w.mention("@lore second");
    const shown = await w.mcp(
      second,
      "card_show",
      chart({ tool: "quest_list" }),
    );
    expect(shown.result?.isError).toBe(true);
    expect(text(shown)).toContain("you did not call quest_list in this turn");
  });
});

/**
 * Cards in a personal conversation, the floating assistant's and the Agents
 * page's (#E249, #Q5879): the same card_show, and an input answered through
 * the same endpoint posts the member's plain next message to the bot.
 */
describe("cards in the assistant (#Q5879)", () => {
  let w: CardWorld;

  beforeEach(async () => {
    w = await cardWorld();
  });

  afterEach(async () => {
    await w.stop();
  });

  it("shows a card in a personal conversation and posts its answer as the member's next message", async ({
    expect,
  }) => {
    const sent = await w.alepha
      .inject(ChatAssistantController)
      .sendAssistantMessage.run(
        { params: { projectId: w.projectId }, body: { body: "plan it" } },
        { user: w.owner },
      );
    const roomId = sent.roomId;
    const [job] = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    const token = await w.keyOf(job!.id);
    const shown = await w.mcp(token, "card_show", {
      v: 1,
      title: "Create the epic?",
      blocks: [
        {
          type: "actions",
          buttons: [{ label: "Create it", posts: "Create the epic" }],
        },
      ],
    });
    expect(shown.result?.isError).not.toBe(true);

    const answerId = sent.answer!.id;
    const row = await w.repos.chatMessages.getById(answerId);
    expect(row.cards).toHaveLength(1);
    await w.repos.chatMessages.updateById(answerId, {
      agentRun: { ...row.agentRun!, status: "done" },
    });
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: roomId } },
    });
    await w.repos.chatSessions.updateById(session!.id, {
      activeAnswerId: null as never,
    });

    const answered = await w.alepha
      .inject(ChatMessageController)
      .answerChatCard.run(
        {
          params: {
            projectId: w.projectId,
            roomId,
            messageId: answerId,
            index: 0,
          },
          body: { posts: "Create the epic" },
        },
        { user: w.owner },
      );
    expect(answered.cards?.[0]?.answer?.value).toEqual({
      posts: "Create the epic",
    });
    const messages = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: roomId } },
      orderBy: [{ column: "id", direction: "asc" }],
    });
    expect(
      messages.some(
        (it) => it.authorId === w.owner.id && it.body === "Create the epic",
      ),
    ).toBe(true);
    expect(messages.at(-1)?.agentRun?.status).toBe("running");
  });
});
