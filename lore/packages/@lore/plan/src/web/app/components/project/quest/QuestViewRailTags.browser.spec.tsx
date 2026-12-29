import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom } from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { useState } from "react";
import { afterEach, describe, it } from "vitest";

import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import QuestViewRailTags from "./QuestViewRailTags.tsx";

const QUEST = {
  id: 7,
  shortId: 4257,
  title: "Trust server errors",
  tags: ["feat", "security", "needs-human"],
} as unknown as QuestResource;

const MANY = ["bug", "perf", "d1", "observability", "bookings"];

const world = {
  can: true,
  sent: [] as { id: number; tags?: string[] }[],
  /**
   * Holds the write until the case releases it.
   */
  release: undefined as (() => void) | undefined,
};

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake(
      {
        updateQuestById: (input: {
          params: { id: number };
          body: { tags?: string[] };
        }) => {
          world.sent.push({ id: input.params.id, tags: input.body.tags });
          return new Promise((resolve) => {
            world.release = () => resolve({ ...QUEST, tags: input.body.tags });
          });
        },
      },
      { can: world.can },
    );
  }
}

/**
 * The rail's tags (#Q4285): an "x" over a chip's own text removes it, and
 * only someone who may update the quest gets one.
 */
describe("QuestViewRailTags", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    world.can = true;
    world.sent = [];
    world.release = undefined;
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    updates: QuestResource[] = [],
    tags: string[] = QUEST.tags ?? [],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(PlanI18n);
    await alepha.start();
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      tagColors: { bookings: "violet" },
    });

    // The page's half: the quest the server answered is the next one drawn.
    const Page = () => {
      const [quest, setQuest] = useState({ ...QUEST, tags });
      return (
        <QuestViewRailTags
          quest={quest}
          onUpdate={(next) => {
            updates.push(next);
            setQuest(next);
          }}
        />
      );
    };

    render(
      <AlephaContext.Provider value={alepha}>
        <Page />
      </AlephaContext.Provider>,
    );
  };

  it("draws the x inside each chip, absolutely and hidden until hover or focus, so the layout never moves", async ({
    expect,
  }) => {
    await mount();

    const chips = screen.getAllByTestId("quest-rail-tag");
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "feat",
      "security",
      "needs-human",
    ]);
    for (const chip of chips) {
      expect(chip.className).toContain("relative");
      const button = chip.querySelector(
        "[data-testid=quest-rail-tag-remove]",
      ) as HTMLElement;
      expect(button.parentElement).toBe(chip);
      const classes = button.className.split(/\s+/);
      expect(classes).toEqual(
        expect.arrayContaining([
          "absolute",
          "inset-0",
          "opacity-0",
          "group-hover/tag:opacity-100",
          "focus-visible:opacity-100",
        ]),
      );
    }
  });

  it("removes the tag through updateQuestById, disabled while it runs, and hands the quest back", async ({
    expect,
  }) => {
    const updates: QuestResource[] = [];
    await mount(updates);

    const remove = screen.getAllByTestId("quest-rail-tag-remove")[1];
    fireEvent.click(remove);

    await waitFor(() =>
      expect(world.sent).toEqual([{ id: 7, tags: ["feat", "needs-human"] }]),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("quest-rail-tag-remove")
          .every((it) => it.hasAttribute("disabled")),
      ).toBe(true),
    );
    world.release?.();
    await waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0].tags).toEqual(["feat", "needs-human"]);
  });

  it("offers no x to someone who cannot update the quest", async ({
    expect,
  }) => {
    world.can = false;
    await mount();

    expect(screen.getAllByTestId("quest-rail-tag")).toHaveLength(3);
    expect(screen.queryAllByTestId("quest-rail-tag-remove")).toHaveLength(0);
  });

  describe("with more than three tags (#Q6527)", () => {
    const openCard = async () => {
      act(() => screen.getByTestId("tags-more").focus());
      return waitFor(() => screen.getByTestId("tags-card"));
    };

    const removeFromCard = async (tag: string) => {
      const card = screen.getByTestId("tags-card");
      world.release = undefined;
      fireEvent.click(
        within(card).getByRole("button", { name: `Remove ${tag}` }),
      );
      await waitFor(() => {
        if (!world.release) throw new AlephaError(`${tag} was not removed`);
      });
      await act(async () => world.release?.());
    };

    it("shows the first two and +N for the others", async ({ expect }) => {
      await mount([], MANY);

      const chips = screen.getAllByTestId("quest-rail-tag");
      expect(chips.map((chip) => chip.textContent)).toEqual(["bug", "perf"]);
      const more = screen.getByTestId("tags-more");
      expect(more.textContent).toBe("+3");
      expect(more.getAttribute("aria-label")).toBe("5 tags, show all");
    });

    it("lists every tag in its colour in the card, on focus and on a click", async ({
      expect,
    }) => {
      await mount([], MANY);

      const card = await openCard();
      const chips = within(card).getAllByTestId("quest-rail-tag");
      expect(chips.map((chip) => chip.textContent)).toEqual(MANY);
      expect(chips[4].className).toContain("bg-violet-500/15");
      expect(chips[0].className).not.toContain("bg-violet-500/15");

      cleanup();
      await alepha?.stop();
      await mount([], MANY);
      fireEvent.click(screen.getByTestId("tags-more"));
      expect(await screen.findByTestId("tags-card")).toBeTruthy();
    });

    it("removes a tag from the card, which stays open down to three tags", async ({
      expect,
    }) => {
      const updates: QuestResource[] = [];
      await mount(updates, MANY);
      await openCard();

      await removeFromCard("bookings");
      await waitFor(() => expect(updates).toHaveLength(1));
      expect(updates[0].tags).toEqual(MANY.slice(0, 4));
      expect(screen.getAllByTestId("tags-card-item")).toHaveLength(4);

      // Three left would show whole on the line, but the card is in use.
      await removeFromCard("bug");
      await waitFor(() => expect(updates).toHaveLength(2));
      expect(screen.getAllByTestId("tags-card-item")).toHaveLength(3);
      expect(screen.getByTestId("tags-more").textContent).toBe("+1");

      // Two left are both on the line: nothing more for a card to show.
      await removeFromCard("perf");
      await waitFor(() => expect(screen.queryByTestId("tags-more")).toBeNull());
      expect(
        screen.getAllByTestId("quest-rail-tag").map((it) => it.textContent),
      ).toEqual(["d1", "observability"]);
    });

    it("moves the focus into the card when +N is pressed from the keyboard, and Escape gives it back", async ({
      expect,
    }) => {
      await mount([], MANY);
      const card = await openCard();

      // `detail: 0` is what Enter and Space send.
      fireEvent.click(screen.getByTestId("tags-more"), { detail: 0 });
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(card).getByRole("button", { name: "Remove bug" }),
        ),
      );

      fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("tags-card")).toBeNull());
      expect(document.activeElement).toBe(screen.getByTestId("tags-more"));
    });

    it("offers no x in the card to someone who cannot update the quest", async ({
      expect,
    }) => {
      world.can = false;
      await mount([], MANY);
      const card = await openCard();

      expect(within(card).getAllByTestId("quest-rail-tag")).toHaveLength(5);
      expect(screen.queryAllByTestId("quest-rail-tag-remove")).toHaveLength(0);
    });
  });
});
