// @vitest-environment jsdom
import { TooltipProvider } from "@alepha/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import AssistantComposer from "./AssistantComposer.tsx";
import AssistantHarnessEmpty from "./AssistantHarnessEmpty.tsx";
import AssistantStarters from "./AssistantStarters.tsx";
import AssistantWelcome from "./AssistantWelcome.tsx";

describe("a new session's page in Agents mode (#Q5956)", () => {
  afterEach(() => {
    cleanup();
  });

  const mount = async (node: ReactNode, lang = "en") => {
    const alepha = Alepha.create().with(AlephaReactI18n);
    alepha.inject(AppI18n);
    alepha.inject(LinkProvider);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    return render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>{node}</TooltipProvider>
      </AlephaContext.Provider>,
    );
  };

  it("asks what the bot should do, in English and in French", async () => {
    await mount(<AssistantHarnessEmpty name="Louis" sprite="runner" />);
    expect(screen.getByRole("heading").textContent).toBe(
      "What should Louis do?",
    );
    cleanup();
    await mount(<AssistantHarnessEmpty name="Louis" />, "fr");
    expect(screen.getByRole("heading").textContent).toBe(
      "Que doit faire Louis ?",
    );
  });

  it("offers the route's questions, and the codebase only when the bot reads it", async () => {
    const view = await mount(
      <AssistantStarters
        routeStarters={["What's open?", "File a quest"]}
        readsCode
        onFillDraft={() => {}}
      />,
    );
    expect(
      [...view.container.querySelectorAll("button")].map(
        (it) => it.textContent,
      ),
    ).toEqual(["What's open?", "File a quest", "Explore the codebase"]);
    cleanup();

    // A project's bot with no code mounted has nothing to offer.
    await mount(
      <AssistantStarters
        routeStarters={[]}
        readsCode={false}
        onFillDraft={() => {}}
      />,
    );
    expect(screen.queryByTestId("assistant-harness-starters")).toBeNull();
  });

  it("fills the message box from a chip without sending", async () => {
    const sent: string[] = [];
    const Harness = () => {
      const [draftFill, setDraftFill] = useState<
        { id: number; text: string } | undefined
      >();
      return (
        <>
          <AssistantComposer
            busy={false}
            onSend={(message) => sent.push(message)}
            onClear={() => {}}
            draftFill={draftFill}
          />
          <AssistantStarters
            routeStarters={["What's open?"]}
            readsCode
            onFillDraft={(text) =>
              setDraftFill((prev) => ({ id: (prev?.id ?? 0) + 1, text }))
            }
          />
        </>
      );
    };
    await mount(<Harness />);
    const box = screen.getByTestId(
      "assistant-composer-input",
    ) as HTMLTextAreaElement;
    fireEvent.click(screen.getByTestId("assistant-starter-route"));
    expect(box.value).toBe("What's open?");
    fireEvent.click(screen.getByTestId("assistant-starter-codebase"));
    expect(box.value).toBe(
      "Explore the codebase in ./src and summarize its structure.",
    );
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(sent).toHaveLength(0);
  });

  it("leaves the float AssistantWelcome unchanged", async () => {
    await mount(
      <AssistantWelcome
        testId="assistant-lore-welcome"
        portrait={<span>L</span>}
        name="Lore"
        message="Ask Lore anything about this project."
      />,
    );
    expect(screen.getByTestId("assistant-lore-welcome").textContent).toContain(
      "Ask Lore anything about this project.",
    );
    expect(screen.queryByTestId("assistant-harness-starters")).toBeNull();
  });
});
