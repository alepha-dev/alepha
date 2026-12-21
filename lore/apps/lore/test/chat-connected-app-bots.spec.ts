import { BotRunner, ChatHostSessions } from "@lore/chat/api";
import { AppSecurityProvider, LoreOAuthScopes } from "@lore/core/api";
import { oauthOptions } from "alepha/api/oauth";
import { afterEach, beforeEach, describe, it } from "vitest";

import { type CardWorld, cardWorld } from "./fixtures/cardWorld.ts";

/**
 * Bots named by a connected app (#Q5906): the tokens of `lore login` (`cli`)
 * and of an MCP connection (`mcp`) both hold `ai:chat`, so a message they send
 * starts the bot's turn; a token without it is refused in the room.
 */
describe("a bot named by a connected app (#Q5906)", () => {
  let w: CardWorld;

  beforeEach(async () => {
    w = await cardWorld((alepha) => {
      // As `main.server.ts` does it, with one scope that writes in a room and
      // may not talk to a bot.
      alepha.set(oauthOptions, {
        realm: "users",
        resource: "/mcp",
        loginPath: "/auth/login",
        scopes: {
          ...LoreOAuthScopes.SCOPES,
          "chat-only": {
            label: "Chat",
            description: "Chat rooms, without the bots.",
            permissions: ["project:*", "chat:*"],
          },
        },
      });
    });
  });

  afterEach(async () => {
    await w.stop();
  });

  /**
   * An access token of the owner's, granted `scope`.
   */
  const tokenOf = async (scope: string): Promise<string> => {
    const tokens = await w.alepha
      .inject(AppSecurityProvider)
      .realm.createToken(w.owner, undefined, {
        clientId: "test-client",
        scopes: [scope],
      });
    return tokens.access_token;
  };

  /**
   * `body` posted in `general` over HTTP, as `lore chat message send` does.
   */
  const post = async (token: string, body: string): Promise<number> => {
    const response = await fetch(
      `${w.baseUrl}/api/projects/${w.projectId}/chat/rooms/${w.generalRoomId}/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ body }),
      },
    );
    await response.text();
    await w.alepha.inject(BotRunner).settled();
    return response.status;
  };

  const jobs = () =>
    w.repos.jobs.findMany({ where: { projectId: { eq: w.projectId } } });

  const answers = async () =>
    (await w.messages()).filter((it) => it.agent === "lore");

  it("starts the bot's turn for a message sent with a cli token", async ({
    expect,
  }) => {
    expect(await post(await tokenOf("cli"), "@lore what is open?")).toBe(200);

    expect(await jobs()).toHaveLength(1);
    const [answer] = await answers();
    expect(answer?.agentRun).toMatchObject({
      status: "running",
      mentionerId: w.owner.id,
    });
  });

  it("starts the bot's turn for chat_message_send with an mcp token", async ({
    expect,
  }) => {
    const sent = await w.mcp(await tokenOf("mcp"), "chat_message_send", {
      room: "general",
      body: "@lore what is open?",
      project: w.projectId,
    });
    expect(sent.result?.isError).not.toBe(true);
    await w.alepha.inject(BotRunner).settled();

    expect(await jobs()).toHaveLength(1);
    expect((await answers())[0]?.agentRun?.status).toBe("running");
  });

  it("answers an open card by a reply typed with a cli token", async ({
    expect,
  }) => {
    const card = await w.repos.chatMessages.create({
      roomId: w.generalRoomId,
      agent: "lore",
      body: "Here is the plan.",
      references: [],
      agentRun: { status: "done", mentionerId: w.owner.id },
      cards: [
        {
          v: 1,
          blocks: [
            {
              type: "actions",
              buttons: [
                { label: "Create it", posts: "Create the epic" },
                { label: "Not now", posts: "Not now" },
              ],
            },
          ],
        },
      ],
    });

    expect(await post(await tokenOf("cli"), "@lore 2")).toBe(200);

    const read = (await w.messages()).find((it) => it.id === card.id)!;
    expect(read.cards![0]!.answer?.value).toEqual({ posts: "Not now" });
  });

  it("says so in the room when the token may not talk to bots", async ({
    expect,
  }) => {
    expect(await post(await tokenOf("chat-only"), "@lore are you there?")).toBe(
      200,
    );

    expect(await jobs()).toHaveLength(0);
    const said = await answers();
    expect(said).toHaveLength(1);
    expect(said[0]!.body).toContain(ChatHostSessions.NEEDS_AI_CHAT);
    expect(said[0]!.agentRun?.status).toBe("failed");
  });
});
