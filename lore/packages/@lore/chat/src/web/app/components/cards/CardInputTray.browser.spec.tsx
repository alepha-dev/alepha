import { virtualClientFake } from "@lore/core/testing";
import {
  BotConsent,
  ComposerTray,
  ComposerTrayRegistry,
  I18n,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { ChatMessageResource } from "../../../../schemas/index.ts";
import { openInputCards } from "../../helpers/openInputCards.ts";
import { ChatI18n } from "../../services/ChatI18n.ts";
import { useCardInputTray } from "./useCardInputTray.tsx";

const answered: unknown[] = [];
let sending: Promise<void> = Promise.resolve();

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      answerChatCard: async (input: unknown) => {
        answered.push(input);
        await sending;
        return {};
      },
    });
  }
}

const ME = "0193f000-0000-7000-8000-0000000000a1";
const OTHER = "0193f000-0000-7000-8000-0000000000a2";

const answer = (
  id: string,
  over: Partial<ChatMessageResource> = {},
  run: Partial<NonNullable<ChatMessageResource["agentRun"]>> = {},
): ChatMessageResource => ({
  id,
  roomId: "0193f000-0000-7000-8000-0000000000ff",
  createdAt: "2026-12-21T10:00:00.000Z",
  agent: "lore",
  body: "Here.",
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  agentRun: { status: "done", mentionerId: ME, ...run },
  cards: [
    {
      v: 1,
      title: `Question ${id.slice(-1)}`,
      blocks: [
        {
          type: "actions",
          buttons: [{ label: "Yes", posts: "yes" }],
        },
      ],
    },
  ],
  ...over,
});

/**
 * The tray above a room's composer (#E249, #Q5872): the input cards a bot
 * asked the reader, open and answerable, and nothing else. Drawn as the
 * room draws it, an entry of the shared tray (#Q5923).
 */
describe("CardInputTray (#Q5872)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    answered.length = 0;
    sending = Promise.resolve();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (messages: ChatMessageResource[], me = ME) => {
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ComposerTrayRegistry).register({
      key: "card-input",
      order: 0,
      useTray: useCardInputTray,
    });
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <ComposerTray
          context={{
            projectId: 7,
            projectSlug: "acme",
            roomId: "0193f000-0000-7000-8000-0000000000ff",
            epicNumbers: [],
            cards: openInputCards(messages, me, () => "Lore"),
          }}
        />
      </AlephaContext.Provider>,
    );
  };

  it("docks the open cards the bot asked the reader, and no other", async () => {
    await mount([
      answer("0193f000-0000-7000-8000-000000000001"),
      // Asked another member.
      answer(
        "0193f000-0000-7000-8000-000000000002",
        {},
        { mentionerId: OTHER },
      ),
      // Answered already.
      answer("0193f000-0000-7000-8000-000000000003", {
        cards: [
          {
            v: 1,
            blocks: [
              { type: "actions", buttons: [{ label: "Yes", posts: "yes" }] },
            ],
            answer: {
              at: "2026-12-21T10:01:00.000Z",
              by: ME,
              value: { posts: "yes" },
            },
          },
        ],
      }),
      // Its turn still runs: the answer could not reach the bot yet.
      answer("0193f000-0000-7000-8000-000000000004", {}, { status: "running" }),
    ]);
    const panels = screen.getAllByTestId("card-input-panel");
    expect(panels).toHaveLength(1);
    expect(panels[0]!.textContent).toContain("Question 1");
    expect(screen.getByRole("button", { name: "Yes" })).toBeDefined();
  });

  it("shows what a button does under its label, and names the button by its label (#Q6654)", async () => {
    await mount([
      answer("0193f000-0000-7000-8000-000000000001", {
        cards: [
          {
            v: 1,
            title: "File the quest?",
            blocks: [
              {
                type: "actions",
                buttons: [
                  {
                    label: "Create it",
                    description: "One quest, with three objectives",
                    posts: "Create the quest",
                  },
                  { label: "Not now", posts: "Not now" },
                ],
              },
            ],
          },
        ],
      }),
    ]);

    const create = screen.getByRole("button", { name: "Create it" });
    expect(create.textContent).toBe(
      "ACreate itOne quest, with three objectives",
    );
    const described = create.getAttribute("aria-describedby")!;
    expect(document.getElementById(described)?.textContent).toBe(
      "One quest, with three objectives",
    );
    expect(create.hasAttribute("title")).toBe(false);
    const later = screen.getByRole("button", { name: "Not now" });
    expect(later.hasAttribute("aria-describedby")).toBe(false);
    // The bot recommended neither: no tag, and no first option put forward.
    expect(later.textContent).toBe("BNot now");
    expect(screen.queryByText("Recommended")).toBeNull();
    expect(create.querySelector(".text-primary-text")).toBeNull();
  });

  it("tags the one option the bot recommends, which a screen reader hears (#Q6838)", async () => {
    await mount([
      answer("0193f000-0000-7000-8000-000000000001", {
        cards: [
          {
            v: 1,
            title: "Which one first?",
            blocks: [
              {
                type: "choice",
                label: "Which one first?",
                recommended: "The guide",
                options: [
                  { label: "The page", description: "What the reader sees" },
                  { label: "The guide", description: "What it explains" },
                ],
              },
            ],
          },
        ],
      }),
    ]);
    expect(screen.getAllByText("Recommended")).toHaveLength(1);
    const guide = screen.getByRole("button", {
      name: "The guide",
      description: "Recommended What it explains",
    });
    expect(
      screen.getByRole("button", {
        name: "The page",
        description: "What the reader sees",
      }),
    ).toBeDefined();
    fireEvent.click(guide);
    await waitFor(() =>
      expect(answered).toMatchObject([{ body: { choice: ["The guide"] } }]),
    );
  });

  it("keeps short buttons without letters, the recommended one tagged (#Q6838)", async () => {
    await mount([
      answer("0193f000-0000-7000-8000-000000000001", {
        cards: [
          {
            v: 1,
            title: "Go on?",
            blocks: [
              {
                type: "actions",
                recommended: "No",
                buttons: [
                  { label: "Yes", posts: "yes" },
                  { label: "No", posts: "no" },
                ],
              },
            ],
          },
        ],
      }),
    ]);
    expect(screen.getByRole("button", { name: "Yes" }).textContent).toBe("Yes");
    expect(
      screen.getByRole("button", { name: "No", description: "Recommended" }),
    ).toBeDefined();
  });

  it("says which of several options is recommended, beside its checkbox (#Q6838)", async () => {
    await mount([
      answer("0193f000-0000-7000-8000-000000000001", {
        cards: [
          {
            v: 1,
            blocks: [
              {
                type: "choice",
                label: "What goes in?",
                multiple: true,
                recommended: "The guide",
                options: [
                  { label: "The page", description: "What the reader sees" },
                  { label: "The guide", description: "What it explains" },
                ],
              },
            ],
          },
        ],
      }),
    ]);
    expect(
      screen.getByRole("checkbox", {
        name: "The guide",
        description: "Recommended · What it explains",
      }),
    ).toBeDefined();
  });

  it("sends one answer on one press, every option disabled until it is sent (#Q6709)", async () => {
    let release = () => {};
    sending = new Promise((resolve) => {
      release = resolve;
    });
    await mount([
      answer("0193f000-0000-7000-8000-000000000001", {
        cards: [
          {
            v: 1,
            title: "Which one first?",
            blocks: [
              {
                type: "choice",
                label: "Which one first?",
                options: [
                  { label: "The page", description: "What the reader sees" },
                  { label: "The guide" },
                ],
              },
            ],
          },
        ],
      }),
    ]);
    const heading = screen.getByRole("heading", { name: "Which one first?" });
    expect(heading).toBeDefined();
    const page = screen.getByRole("button", { name: "The page" });
    const guide = screen.getByRole("button", { name: "The guide" });
    fireEvent.click(page);
    await waitFor(() => expect(answered).toHaveLength(1));
    expect(page.hasAttribute("disabled")).toBe(true);
    expect(guide.hasAttribute("disabled")).toBe(true);
    expect(page.getAttribute("aria-busy")).toBe("true");
    expect(guide.hasAttribute("aria-busy")).toBe(false);
    fireEvent.click(guide);
    release();
    await waitFor(() => expect(page.hasAttribute("disabled")).toBe(false));
    expect(answered).toMatchObject([
      { body: { choice: ["The page"] }, params: { index: 0 } },
    ]);
  });

  it("asks a choice of several once, its options named by their labels (#Q6709)", async () => {
    await mount([
      answer("0193f000-0000-7000-8000-000000000001", {
        cards: [
          {
            v: 1,
            blocks: [
              {
                type: "choice",
                label: "What goes in?",
                multiple: true,
                options: [
                  { label: "The page", description: "What the reader sees" },
                  { label: "The guide", description: "What it explains" },
                ],
              },
            ],
          },
        ],
      }),
    ]);
    expect(screen.getAllByText("What goes in?")).toHaveLength(1);
    const group = screen.getByRole("group", { name: "What goes in?" });
    fireEvent.click(within(group).getByRole("checkbox", { name: "The guide" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(answered).toMatchObject([{ body: { choice: ["The guide"] } }]),
    );
  });

  it("still draws a card stored without a title", async () => {
    await mount([
      answer("0193f000-0000-7000-8000-000000000001", {
        cards: [
          {
            v: 1,
            blocks: [
              {
                type: "actions",
                buttons: [
                  { label: "Yes", posts: "yes" },
                  { label: "No", posts: "no" },
                ],
              },
            ],
          },
        ],
      }),
    ]);
    expect(screen.getByTestId("card-input-panel").textContent).toContain(
      "Yes / No",
    );
  });

  it("shows nothing to another member", async () => {
    await mount([answer("0193f000-0000-7000-8000-000000000001")], OTHER);
    expect(screen.queryByTestId("card-input-tray")).toBeNull();
  });
});
