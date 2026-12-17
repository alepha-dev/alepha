import { I18n, SpeechRecognitionProvider } from "@lore/core/web";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, it } from "vitest";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import ChatComposer, { type ChatMentionCandidate } from "./ChatComposer.tsx";

const ROOM: ChatRoomResource = {
  id: crypto.randomUUID(),
  projectId: 1,
  name: "general",
  private: false,
  createdAt: "2026-11-19T12:00:00.000Z",
  memberCount: 3,
  joined: true,
};

const CANDIDATES: ChatMentionCandidate[] = [
  { handle: "ada", label: "Ada Lovelace" },
  { handle: "alan", label: "Alan Turing" },
  { handle: "grace", label: "Grace Hopper" },
  { handle: "lore", label: "Lore", agent: true, builtin: true },
  { handle: "jarvis", label: "Jarvis", agent: true },
];

/**
 * The composer's `@` popup (#E161, #Q3937), driven by keyboard only: what a
 * member typing a message does, and what a screen reader follows.
 */
describe("ChatComposer", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    sent: string[] = [],
    answer: () => Promise<boolean> = async () => true,
    keys: string[] = [],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(SpeechRecognitionProvider);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <ChatComposer
          room={ROOM}
          candidates={CANDIDATES}
          onUpload={async () => undefined}
          onSend={async (body, _files, key) => {
            sent.push(body);
            keys.push(key);
            return answer();
          }}
        />
      </AlephaContext.Provider>,
    );
    return screen.getByRole("combobox") as HTMLTextAreaElement;
  };

  const type = (input: HTMLTextAreaElement, text: string) => {
    fireEvent.change(input, {
      target: { value: text, selectionStart: text.length },
    });
    input.setSelectionRange(text.length, text.length);
    fireEvent.select(input);
  };

  const options = () =>
    screen
      .queryAllByRole("option")
      .map((option) => option.getAttribute("data-handle"));

  it("opens on @ with the agent first, and narrows as you type", async ({
    expect,
  }) => {
    const input = await mount();

    type(input, "hi @");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(options()[0]).toBe("lore");
    expect(options()).toHaveLength(5);

    type(input, "hi @a");
    expect(options()).toEqual(["ada", "alan"]);

    // A word of the name counts too.
    type(input, "hi @hop");
    expect(options()).toEqual(["grace"]);
  });

  it("lists a project's agent with its initials and its name, and inserts its handle", async ({
    expect,
  }) => {
    const input = await mount();

    type(input, "@ja");
    expect(options()).toEqual(["jarvis"]);
    const option = screen.getByRole("option");
    expect(option.textContent).toContain("Jarvis");
    expect(
      option.querySelector("[data-testid='chat-agent-initials']")?.textContent,
    ).toBe("JA");
    // The built-in keeps its bot and its hint.
    type(input, "@lor");
    expect(screen.getByRole("option").textContent).toContain("Prompt the bot");

    type(input, "@ja");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("@jarvis ");
  });

  it("moves with the arrows, inserts with Enter, and sends nothing while choosing", async ({
    expect,
  }) => {
    const sent: string[] = [];
    const input = await mount(sent);

    type(input, "ping @a");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      screen.getAllByRole("option")[0]!.id,
    );
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(
      screen.getAllByRole("option")[1]!.getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input.value).toBe("ping @alan ");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("inserts with Tab and closes on Escape", async ({ expect }) => {
    const input = await mount();

    type(input, "@gr");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("@grace ");

    type(input, "@grace and @");
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input.value).toBe("@grace and @");
  });

  it("does not open inside a word, as in an email address", async ({
    expect,
  }) => {
    const input = await mount();

    type(input, "mail ada@ex");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("empties on Enter before the send answers, and gets the text back when it fails", async ({
    expect,
  }) => {
    let answer!: (ok: boolean) => void;
    const sent: string[] = [];
    const input = await mount(
      sent,
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );

    type(input, "hello there");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual(["hello there"]);
    expect(input.value).toBe("");

    await act(async () => answer(false));
    expect(input.value).toBe("hello there");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("");
    await act(async () => answer(true));
    expect(input.value).toBe("");
  });

  it("resends the words a failed send gave back under the same key, and an edit under a new one (#Q5199)", async ({
    expect,
  }) => {
    let answer!: (ok: boolean) => void;
    const keys: string[] = [];
    const input = await mount(
      [],
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
      keys,
    );

    type(input, "@jarvis go");
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => answer(false));
    expect(input.value).toBe("@jarvis go");

    // Sent again as given back: the same message, the same key.
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => answer(false));
    expect(keys[1]).toBe(keys[0]);

    // Edited: another message.
    type(input, "@jarvis go now");
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => answer(true));
    expect(keys[2]).not.toBe(keys[0]);

    // Sent: the next message, even with the same words, is a new one.
    type(input, "@jarvis go now");
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => answer(true));
    expect(keys[3]).not.toBe(keys[2]);
    expect(new Set(keys).size).toBe(3);
  });

  /**
   * #Q4867: a mention being typed is drawn on the pill's blue, behind the
   * text, before it is sent.
   */
  describe("the mention highlight", () => {
    const highlight = () => screen.getByTestId("chat-composer-highlight");
    const marked = () =>
      screen
        .queryAllByTestId("chat-composer-mention")
        .map((it) => it.textContent);

    it("marks a handle that names a member or an agent, and keeps the text as typed", async ({
      expect,
    }) => {
      const input = await mount();

      type(input, "hi @ada and @Jarvis, then @lore.");
      expect(marked()).toEqual(["@ada", "@Jarvis", "@lore"]);
      // The backdrop holds the very text, so it wraps as the textarea does,
      // hidden from a screen reader, which reads the textarea.
      expect(highlight().textContent).toBe("hi @ada and @Jarvis, then @lore.");
      expect(highlight().getAttribute("aria-hidden")).toBe("true");
    });

    it("leaves plain what names nobody: an email, a stray @, an unknown handle, code", async ({
      expect,
    }) => {
      const input = await mount();

      type(input, "mail ada@example.com or @ or @bob, not `@ada`");
      expect(marked()).toEqual([]);
    });

    it("marks the handles a sent message would, when the room gives them", async ({
      expect,
    }) => {
      alepha = Alepha.create()
        .with(AlephaLogger)
        .with(AlephaDateTime)
        .with(AlephaReact)
        .with(AlephaReactI18n)
        .with(SpeechRecognitionProvider);
      alepha.inject(I18n);
      alepha.inject(ChatI18n);
      await alepha.start();
      render(
        <AlephaContext.Provider value={alepha}>
          <ChatComposer
            room={ROOM}
            candidates={CANDIDATES}
            mentionHandles={["me", "ada"]}
            onUpload={async () => undefined}
            onSend={async () => true}
          />
        </AlephaContext.Provider>,
      );
      const input = screen.getByRole("combobox") as HTMLTextAreaElement;

      // The writer is no popup candidate, yet their handle is a pill once
      // sent; a candidate missing from the list is not.
      type(input, "@me and @ada, not @grace");
      expect(marked()).toEqual(["@me", "@ada"]);
    });

    it("follows the text as it changes, a mention inserted from the popup included", async ({
      expect,
    }) => {
      const input = await mount();

      type(input, "ping @gr");
      expect(marked()).toEqual([]);
      fireEvent.keyDown(input, { key: "Enter" });
      expect(input.value).toBe("ping @grace ");
      expect(marked()).toEqual(["@grace"]);

      type(input, "");
      expect(highlight().textContent).toBe("");
    });
  });
});
