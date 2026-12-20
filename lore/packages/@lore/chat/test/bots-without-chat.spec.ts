import { AgentAccountService } from "@lore/core/api";
import { createTestMachine } from "@lore/core/testing/machines";
import { HttpError } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  ChatAgentController,
  ChatAssistantController,
  ChatAudience,
  ChatMessageController,
  ChatRoomController,
} from "../src/api/index.ts";
import { ChatTestKit } from "./chatTestKit.ts";

/**
 * Bots are not Chat's (#Q5697): with the `chat` capability off, and with
 * `prompts` off too, a project's bots are listed, edited and talked to, gated
 * on `project:read` (`chat:agent` to write), while team rooms stay Chat's.
 * And a project can run bots only with an Agent host and an agent account or
 * a signed-in host agent: a deploy-only machine is not enough.
 */
describe("bots without chat", () => {
  let kit: ChatTestKit;

  afterEach(async () => {
    await kit.stop();
  });

  const status = async (call: Promise<unknown>): Promise<number> => {
    try {
      await call;
      return 200;
    } catch (error) {
      if (error instanceof HttpError) return error.status;
      throw error;
    }
  };

  const setCapability = (key: "chat" | "prompts", enabled: boolean) =>
    kit.capabilities.setCapability.fetch(
      { params: { projectId: kit.projectId, key }, body: { enabled } },
      { user: kit.owner },
    );

  const agentHost = (tools: { signedIn: boolean }) =>
    createTestMachine(kit.alepha, {
      projectId: kit.projectId,
      slug: "dev-host",
      createdBy: kit.owner.id,
      runners: {
        lanes: { write: 1, read: 1, chat: 4 },
        tools: [
          {
            name: "claude",
            kind: "agent",
            found: true,
            signedIn: tools.signedIn,
            version: "2",
            messages: true,
          },
        ],
      },
    });

  const account = () =>
    kit.alepha.inject(AgentAccountService).create(
      kit.projectId,
      {
        name: "claude-main",
        agent: "claude",
        kind: "subscription",
        secret: "sk-ant-oat01-bots-without-chat-token-0123456789",
      },
      kit.owner,
    );

  const available = async () =>
    (
      await kit.alepha
        .inject(ChatAgentController)
        .getBotsAvailability.fetch(
          { params: { projectId: kit.projectId } },
          { user: kit.viewer },
        )
    ).data.available;

  for (const off of [["chat"], ["chat", "prompts"]] as const) {
    it(`lists, edits and talks to bots with ${off.join(" and ")} off`, async ({
      expect,
    }) => {
      kit = await ChatTestKit.boot();
      await agentHost({ signedIn: true });
      await account();
      for (const key of off) await setCapability(key, false);
      const agents = kit.alepha.inject(ChatAgentController);
      const assistant = kit.alepha.inject(ChatAssistantController);
      const params = { projectId: kit.projectId };

      expect(await available()).toBe(true);

      // `chat:agent` still writes, a Member still may not.
      expect(
        await status(
          agents.createChatAgent.fetch(
            { params, body: { handle: "jarvis", name: "Jarvis" } },
            { user: kit.member },
          ),
        ),
      ).toBe(403);
      const { data: jarvis } = await agents.createChatAgent.fetch(
        {
          params,
          body: { handle: "jarvis", name: "Jarvis", prePrompt: "Check." },
        },
        { user: kit.owner },
      );

      // Every member reads them, the playbook included; a stranger does not.
      const listed = await agents.listChatAgents.fetch(
        { params },
        { user: kit.viewer },
      );
      expect(listed.data.items.map((it) => it.handle)).toEqual([
        "lore",
        "jarvis",
      ]);
      const read = await agents.getChatAgent.fetch(
        { params: { ...params, agentId: jarvis.id } },
        { user: kit.viewer },
      );
      expect(read.data.prePrompt).toBe("Check.");
      expect(
        await status(
          agents.listChatAgents.fetch({ params }, { user: kit.stranger }),
        ),
      ).toBe(403);

      // The assistant answers: Lore is enabled for a member.
      const assistantStatus = await assistant.getAssistantStatus.fetch(
        { params },
        { user: kit.member },
      );
      expect(assistantStatus.data).toMatchObject({
        enabled: true,
        allowed: true,
      });
      expect(
        (
          await assistant.listAssistantConversations.fetch(
            { params },
            { user: kit.member },
          )
        ).data,
      ).toBeDefined();

      // Team rooms stay Chat's.
      expect(
        await status(
          kit.alepha
            .inject(ChatRoomController)
            .listChatRooms.fetch({ params }, { user: kit.owner }),
        ),
      ).not.toBe(200);
    });
  }

  it("reads a personal bot room and streams it with chat off", async ({
    expect,
  }) => {
    kit = await ChatTestKit.boot();
    await agentHost({ signedIn: true });
    await account();
    await setCapability("chat", false);
    const personal = await kit.alepha.inject(ChatAudience).readableRoomIds(
      [
        {
          id: "01900000-0000-7000-8000-000000000001",
          projectId: kit.projectId,
          personalOf: kit.member.id,
          private: true,
        } as never,
        {
          id: "01900000-0000-7000-8000-000000000002",
          projectId: kit.projectId,
          personalOf: kit.viewer.id,
          private: true,
        } as never,
      ],
      kit.member.id,
    );
    expect([...personal]).toEqual(["01900000-0000-7000-8000-000000000001"]);
    expect(
      await kit.alepha.inject(ChatAudience).of({
        id: "01900000-0000-7000-8000-000000000001",
        projectId: kit.projectId,
        personalOf: kit.member.id,
        private: true,
      } as never),
    ).toEqual([kit.member.id]);

    // A team room's messages are still refused with Chat off.
    expect(
      await status(
        kit.alepha.inject(ChatMessageController).listChatMessages.fetch(
          {
            params: {
              projectId: kit.projectId,
              roomId: "01900000-0000-7000-8000-000000000003",
            },
            query: {},
          },
          { user: kit.owner },
        ),
      ),
    ).not.toBe(200);
  });

  it("counts an Agent host and an account, or a host signed in, never a deploy-only machine", async ({
    expect,
  }) => {
    kit = await ChatTestKit.boot();
    await setCapability("chat", false);

    // A machine with no runners runs no agent: no bots, account or not.
    await createTestMachine(kit.alepha, {
      projectId: kit.projectId,
      slug: "deploy-only",
      createdBy: kit.owner.id,
      runners: false,
    });
    expect(await available()).toBe(false);
    await account();
    expect(await available()).toBe(false);

    // An Agent host: the account counts now.
    await agentHost({ signedIn: false });
    expect(await available()).toBe(true);
  });

  it("counts an agent signed in on the host with no account", async ({
    expect,
  }) => {
    kit = await ChatTestKit.boot();
    await setCapability("chat", false);
    await agentHost({ signedIn: true });
    expect(await available()).toBe(true);
  });

  it("refuses bots to a host with no account and no agent signed in", async ({
    expect,
  }) => {
    kit = await ChatTestKit.boot();
    await agentHost({ signedIn: false });
    expect(await available()).toBe(false);
  });
});
