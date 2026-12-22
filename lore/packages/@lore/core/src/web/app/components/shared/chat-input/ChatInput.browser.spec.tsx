import { act, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { useState } from "react";
import { afterEach, describe, it } from "vitest";

import { I18n } from "../../../services/I18n.ts";
import ChatInput, { type ChatInputProps } from "./ChatInput.tsx";

/**
 * Lore's one chat input (#Q5088), driven by keyboard: `@` mentions, the `/`
 * command menu and `/clear`, Enter sending, Shift+Enter breaking the line,
 * and what a surface turns off.
 */
describe("ChatInput", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    props: Partial<ChatInputProps> = {},
  ): Promise<{ input: HTMLTextAreaElement; sent: string[] }> => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const sent: string[] = [];
    const Harness = () => {
      const [value, setValue] = useState("");
      return (
        <ChatInput
          label="Message"
          value={value}
          onValueChange={setValue}
          onSend={() => {
            sent.push(value);
            setValue("");
          }}
          testIds={{
            input: "input",
            commands: "commands",
            mentions: "mentions",
          }}
          {...props}
        />
      );
    };
    render(
      <AlephaContext.Provider value={alepha}>
        <Harness />
      </AlephaContext.Provider>,
    );
    return { input: screen.getByTestId("input") as HTMLTextAreaElement, sent };
  };

  const type = (input: HTMLTextAreaElement, text: string) => {
    fireEvent.change(input, {
      target: { value: text, selectionStart: text.length },
    });
    input.setSelectionRange(text.length, text.length);
    fireEvent.select(input);
  };

  it("names the phone keyboard's key after what Enter does", async ({
    expect,
  }) => {
    const { input } = await mount();
    expect(input.getAttribute("enterkeyhint")).toBe("send");
  });

  it("keeps the return key where Enter breaks the line", async ({ expect }) => {
    const { input } = await mount({ sendOnEnter: false });
    expect(input.getAttribute("enterkeyhint")).toBe("enter");
  });

  const options = (testId: string) =>
    [
      ...(screen.queryByTestId(testId)?.querySelectorAll("[role=option]") ??
        []),
    ].map((it) => ({
      text: it.textContent,
      selected: it.getAttribute("aria-selected") === "true",
    }));

  it("sends on Enter, breaks the line on Shift+Enter, and sends nothing empty", async ({
    expect,
  }) => {
    const { input, sent } = await mount();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual([]);
    type(input, "hello");
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(sent).toEqual([]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual(["hello"]);
    expect(input.value).toBe("");
  });

  it("leaves Enter to the surface when it sends from its own shortcut", async ({
    expect,
  }) => {
    const keys: string[] = [];
    const { input, sent } = await mount({
      sendOnEnter: false,
      onKeyDown: (event) => keys.push(event.key),
    });
    type(input, "hello");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual([]);
    expect(keys).toEqual(["Enter"]);
  });

  it("opens the / menu on a leading slash, narrows it, moves with the arrows and runs the command with Enter, emptied", async ({
    expect,
  }) => {
    const ran: string[] = [];
    const { input, sent } = await mount({
      commands: [
        {
          name: "clear",
          description: "Start over",
          run: () => ran.push("clear"),
        },
        { name: "help", description: "Show help", run: () => ran.push("help") },
      ],
    });
    expect(screen.queryByTestId("commands")).toBeNull();

    type(input, "/");
    expect(options("commands")).toEqual([
      { text: "/clearStart over", selected: true },
      { text: "/helpShow help", selected: false },
    ]);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options("commands")[1]!.selected).toBe(true);

    type(input, "/cl");
    expect(options("commands").map((it) => it.text)).toEqual([
      "/clearStart over",
    ]);
    act(() => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(ran).toEqual(["clear"]);
    expect(sent).toEqual([]);
    expect(input.value).toBe("");
    expect(screen.queryByTestId("commands")).toBeNull();
  });

  it("closes the / menu on Escape, opens it again as typing goes on, and never opens past the first word", async ({
    expect,
  }) => {
    const { input, sent } = await mount({
      commands: [{ name: "clear", description: "Start over", run: () => {} }],
    });
    type(input, "/c");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("commands")).toBeNull();
    type(input, "/cl");
    expect(options("commands")).toHaveLength(1);
    type(input, "/clear now");
    expect(screen.queryByTestId("commands")).toBeNull();
    type(input, "a /clear");
    expect(screen.queryByTestId("commands")).toBeNull();
    // A slash nothing matches is a message like any other.
    type(input, "/nothing");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sent).toEqual(["/nothing"]);
  });

  it("offers no / menu on a surface that gives no command", async ({
    expect,
  }) => {
    const { input } = await mount();
    type(input, "/");
    expect(screen.queryByTestId("commands")).toBeNull();
    expect(input.getAttribute("role")).toBeNull();
  });

  it("opens @ mentions with the first ones on top, inserts the handle with Tab, and marks it", async ({
    expect,
  }) => {
    const { input } = await mount({
      mentions: {
        candidates: [
          { handle: "ada", label: "Ada Lovelace" },
          { handle: "lore", label: "Lore", first: true },
        ],
      },
    });
    type(input, "hi @");
    expect(options("mentions").map((it) => it.text)).toEqual([
      "@loreLore",
      "@adaAda Lovelace",
    ]);
    type(input, "hi @ad");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("hi @ada ");
    expect(screen.queryByTestId("mentions")).toBeNull();
    expect(
      screen.getByTestId("chat-composer-highlight").querySelector("mark")
        ?.textContent,
    ).toBe("@ada");
  });

  it("shows no + on a surface that takes no file", async ({ expect }) => {
    await mount();
    expect(screen.queryByLabelText("Add")).toBeNull();
  });

  it("attaches what is pasted on a surface that takes files", async ({
    expect,
  }) => {
    const got: string[] = [];
    const { input } = await mount({
      onFiles: (files) => got.push(...files.map((it) => it.name)),
    });
    expect(screen.getByLabelText("Add")).toBeTruthy();
    fireEvent.paste(input, {
      clipboardData: { files: [new File(["x"], "shot.png")] },
    });
    expect(got).toEqual(["shot.png"]);
  });
});
