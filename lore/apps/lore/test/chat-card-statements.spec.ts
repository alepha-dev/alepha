import {
  BotController,
  BotRunner,
  ChatAssistantController,
  ChatMessageController,
} from "@lore/chat/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { RuntimeRulesProvider } from "alepha";
import { UserService } from "alepha/api/users";
import { OrmRuntimeRules } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import { type CardWorld, cardWorld } from "./fixtures/cardWorld.ts";
import { StatementCounter } from "./fixtures/StatementCounter.ts";

/**
 * How many statements one answer to a bot's card sends (#Q5995): recording
 * it, posting it and starting the bot's next turn, which one request does.
 * `db.too-many-queries` reports past 60. Each bound is two over what the
 * answer takes today.
 */
describe("statements of a card answer (#Q5995)", () => {
  const ROUTE = "POST /cards/answer";

  let w: CardWorld;

  beforeEach(async () => {
    w = await cardWorld((alepha) =>
      alepha.with({ provide: OrmRuntimeRules, use: StatementCounter }),
    );
    // Several ranks: the audience of a room reads each one.
    const users = w.alepha.inject(UserService);
    for (const rank of ["admin", "member", "viewer"]) {
      const user = await users.createUser({
        email: `${rank}@example.com`,
        username: `the-${rank}`,
        roles: ["user"],
      });
      await createTestMemberByProjectId(w.alepha, w.projectId, user.id, {
        rank,
      });
    }
  });

  afterEach(async () => {
    await w.stop();
  });

  /**
   * The bot of `roomId`'s one session shows a card on its running answer,
   * and its turn ends, its job with it: the next turn has one to start,
   * which costs more than a message to a job still there.
   */
  const ask = async (roomId: string, token: string): Promise<string> => {
    await w.mcp(token, "card_show", {
      v: 1,
      title: "Create the epic?",
      blocks: [
        {
          type: "actions",
          buttons: [{ label: "Create it", posts: "Create the epic" }],
        },
      ],
    });
    const [session] = await w.repos.chatSessions.findMany({
      where: { roomId: { eq: roomId } },
    });
    const answer = await w.repos.chatMessages.getById(session!.activeAnswerId!);
    await w.repos.chatMessages.updateById(answer.id, {
      agentRun: { ...answer.agentRun!, status: "done" },
    });
    await w.repos.chatSessions.updateById(session!.id, {
      activeAnswerId: null as never,
    });
    await w.repos.jobs.updateById(session!.jobId!, { status: "succeeded" });
    return answer.id;
  };

  /**
   * Answers the card, and waits for the turn it starts: the statements of
   * both, by shape.
   */
  const statementsOf = async (roomId: string, messageId: string) => {
    const counter = w.alepha.inject(StatementCounter);
    counter.reset();
    const answered = await w.alepha
      .inject(RuntimeRulesProvider)
      .runUnit({ kind: "request", route: ROUTE }, async () => {
        const resource = await w.alepha
          .inject(ChatMessageController)
          .answerChatCard.run(
            {
              params: { projectId: w.projectId, roomId, messageId, index: 0 },
              body: { posts: "Create the epic" },
            },
            { user: w.owner },
          );
        await w.alepha.inject(BotRunner).settled();
        return resource;
      });
    return { answered, count: counter.count(ROUTE) };
  };

  const createBot = () =>
    w.alepha.inject(BotController).createBot.run(
      {
        params: { projectId: w.projectId },
        body: { name: "Concierge", prePrompt: "Triage incoming requests." },
      },
      { user: w.owner },
    );

  it("stay well under the limit in a room", async ({ expect }) => {
    await createBot();
    const { token } = await w.mention("@concierge plan member onboarding");
    const messageId = await ask(w.generalRoomId, token);

    const { answered, count } = await statementsOf(w.generalRoomId, messageId);

    expect(answered.cards?.[0]?.answer?.value).toEqual({
      posts: "Create the epic",
    });
    const last = (await w.messages()).at(-1)!;
    expect(last.agentRun?.status).toBe("running");
    expect(count).toBeLessThanOrEqual(54);
  });

  it("stay well under the limit in a personal conversation", async ({
    expect,
  }) => {
    const bot = await createBot();
    const sent = await w.alepha
      .inject(ChatAssistantController)
      .sendAssistantMessage.run(
        {
          params: { projectId: w.projectId },
          body: { agentId: bot.id, body: "Plan it" },
        },
        { user: w.owner },
      );
    const [job] = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    const messageId = await ask(sent.roomId, await w.keyOf(job!.id));

    const { answered, count } = await statementsOf(sent.roomId, messageId);

    expect(answered.cards?.[0]?.answer?.value).toEqual({
      posts: "Create the epic",
    });
    expect(count).toBeLessThanOrEqual(53);
  });
});
