import { ChatFeedHub } from "@lore/chat/web";
import { virtualClientFake } from "@lore/core/testing";
import { BotConsent, I18n, MemberFeedHub } from "@lore/core/web";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import { useAssistantChat } from "./useAssistantChat.ts";

const ROOM = "00000000-0000-4000-8000-000000000001";

describe("useAssistantChat", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const setup = async (
    answer?: object,
    onToolsRan?: (names: string[]) => void,
  ) => {
    const answers: Array<() => void> = [];
    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          // Never answers: a session still opening.
          listChatMessages: () => new Promise(() => {}),
          sendAssistantMessage: () =>
            new Promise((resolve) => {
              answers.push(() =>
                resolve({
                  roomId: ROOM,
                  message: {
                    id: "m1",
                    roomId: ROOM,
                    body: "Hello",
                    attachments: [],
                  },
                  ...(answer ? { answer } : {}),
                }),
              );
            }),
        });
      }
    }
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    const hook = renderHook(
      () => useAssistantChat({ projectId: 1, onToolsRan }),
      {
        wrapper: (props: { children: ReactNode }) => (
          <AlephaContext.Provider value={alepha!}>
            {props.children}
          </AlephaContext.Provider>
        ),
      },
    );
    return { answers, hook };
  };

  it("sends nothing when the person refuses that it goes to an AI service (#Q5952)", async ({
    expect,
  }) => {
    const { answers, hook } = await setup();
    alepha!.inject(BotConsent).ask = async () => false;
    const sent = await act(() => hook.result.current.send("Hello"));
    expect(sent).toEqual({ ok: false, reason: "cancelled" });
    expect(answers).toHaveLength(0);
    expect(hook.result.current.messages).toEqual([]);
  });

  it("opens the room its first message went to", async ({ expect }) => {
    const { answers, hook } = await setup();
    act(() => void hook.result.current.send("Hello"));
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0]!());
    await waitFor(() => expect(hook.result.current.conversationId).toBe(ROOM));
  });

  it("does not reopen the room of a message still being sent when a new session was opened meanwhile (#Q5895)", async ({
    expect,
  }) => {
    const { answers, hook } = await setup();
    act(() => void hook.result.current.send("Hello"));
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => {
      await hook.result.current.open();
    });
    await act(async () => answers[0]!());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.conversationId).toBeUndefined();
    expect(hook.result.current.messages).toEqual([]);
  });

  it("reads the sessions again when one that is not open ends its answer (#Q5987)", async ({
    expect,
  }) => {
    await setup();
    const key = ["assistant-conversations", 1, undefined];
    const queries = alepha!.inject(QueryCache);
    const end = (status: "running" | "done") =>
      act(() =>
        alepha!.inject(ChatFeedHub).publish({
          type: "message.updated",
          projectId: 1,
          roomId: ROOM,
          message: { id: "a1", roomId: ROOM, body: "Hi", agentRun: { status } },
        } as never),
      );
    queries.set(key, { items: [] });
    end("running");
    expect(queries.get(key)).toBeDefined();
    end("done");
    expect(queries.get(key)).toBeUndefined();
    // Once per answer, however many frames follow its end.
    queries.set(key, { items: [] });
    end("done");
    expect(queries.get(key)).toBeDefined();
  });

  /**
   * The send's reply reads the answer as it starts: what the feed said of it
   * meanwhile is newer (#Q6121).
   */
  describe("an answer the feed moved before the send's reply came back", () => {
    const answer = (status: string, body = "") => ({
      id: "m2",
      roomId: ROOM,
      agent: "job",
      body,
      attachments: [],
      agentRun: { status, tools: [{ name: "quest_create", state: "done" }] },
    });
    const publish = (message: object) =>
      act(() =>
        alepha!.inject(ChatFeedHub).publish({
          type: "message.updated",
          projectId: 1,
          roomId: ROOM,
          message,
        } as never),
      );
    const statusOf = (hook: Awaited<ReturnType<typeof setup>>["hook"]) =>
      hook.result.current.messages.find((it) => it.id === "m2")?.agentRun
        ?.status;

    for (const status of ["done", "failed", "paused"]) {
      it(`stays ${status} in an open session, and in the one a first message opens`, async ({
        expect,
      }) => {
        const { answers, hook } = await setup(answer("running"));

        for (const [index, text] of ["Hello", "Again"].entries()) {
          act(() => void hook.result.current.send(text));
          await waitFor(() => expect(answers).toHaveLength(index + 1));
          publish(answer(status, "Finished"));
          await act(async () => answers[index]!());
          await waitFor(() =>
            expect(hook.result.current.conversationId).toBe(ROOM),
          );
          expect(statusOf(hook)).toBe(status);
          // The next message's answer starts over.
          publish(answer("running"));
          expect(statusOf(hook)).toBe("running");
        }
      });
    }

    it("refreshes what the turn wrote", async ({ expect }) => {
      const onToolsRan: string[][] = [];
      const { answers, hook } = await setup(answer("running"), (names) =>
        onToolsRan.push(names),
      );
      act(() => void hook.result.current.send("Hello"));
      await waitFor(() => expect(answers).toHaveLength(1));
      publish(answer("done", "Finished"));
      await act(async () => answers[0]!());
      await waitFor(() => expect(onToolsRan).toEqual([["quest_create"]]));
    });
  });

  it("stops opening when a new session replaces one that has not answered yet", async ({
    expect,
  }) => {
    const { hook } = await setup();
    act(() => void hook.result.current.open(ROOM));
    await waitFor(() => expect(hook.result.current.loading).toBe(true));
    await act(async () => {
      await hook.result.current.open();
    });
    expect(hook.result.current.conversationId).toBeUndefined();
    expect(hook.result.current.loading).toBe(false);
  });
});
