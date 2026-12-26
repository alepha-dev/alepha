import { ChatI18n } from "@lore/chat/web";
import { virtualClientFake } from "@lore/core/testing";
import {
  I18n,
  WikiLinkHoverProvider,
  BROKEN_HREF_PREFIX,
} from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import { PlanI18n } from "@lore/plan/web";
import { WorkShell } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { RememberI18n } from "@lore/remember/web";
import { KnowledgeShell } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";

/**
 * Serves nothing: the link below is a broken reference, the one kind of card
 * that sends no request, so these cases are about the card and not a fetch.
 */
class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({});
  }
}

/**
 * A rect from `top` to `bottom`, from 40px to `right` on the x axis.
 */
const rectOf = (top: number, bottom: number, right: number): DOMRect =>
  ({
    top,
    bottom,
    left: 40,
    right,
    width: right - 40,
    height: bottom - top,
    x: 40,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

/**
 * The hover card follows its link while the folio scrolls (#Q2354), and still
 * closes when the pointer leaves the link (#Q1183).
 *
 * jsdom lays nothing out, so every rect here is assigned: the pane is the
 * folio's scroll container, 500px tall from the top of the viewport, and the
 * link's rect is moved between scroll events the way a real scroll moves it.
 */
describe("the wiki-link hover card", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const setup = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(PlanI18n);
    alepha.inject(RememberI18n);
    alepha.inject(ShipI18n);
    alepha.inject(PlanRequirementsI18n);
    alepha.inject(ChatI18n);
    alepha.inject(PromptsI18n);
    // The kinds the app registers (#E75, #Q2624).
    alepha.inject(KnowledgeShell);
    alepha.inject(WorkShell);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <div data-testid="pane" style={{ overflowY: "auto" }}>
          <WikiLinkHoverProvider
            projectId={1}
            projectSlug="acme"
            attachments={[]}
          >
            <p>
              <a
                data-testid="link"
                href={`${BROKEN_HREF_PREFIX}quest-not-found`}
              >
                [[#Q1]]
              </a>
              <span data-testid="prose"> and some prose after it.</span>
            </p>
          </WikiLinkHoverProvider>
        </div>
      </AlephaContext.Provider>,
    );

    const pane = view.getByTestId("pane");
    const link = view.getByTestId("link");
    pane.getBoundingClientRect = () => rectOf(0, 500, 800);
    let linkTop = 200;
    // A link 20px tall and 120px wide.
    link.getBoundingClientRect = () => rectOf(linkTop, linkTop + 20, 160);

    const card = () =>
      document.querySelector<HTMLElement>('[data-slot="wiki-link-hover-card"]');
    const open = async () => {
      fireEvent.mouseOver(link);
      await waitFor(() => {
        if (!card()) throw new Error("the card has not opened");
      });
      // On screen is not yet following its link. The hover delay's timer
      // commits the card outside `act`, and React yields for a paint after
      // that commit, so the passive effect that attaches the scroll listener
      // runs in a later Scheduler task. `waitFor` returns through a
      // `setTimeout(0)`, which a process that lost the CPU for a millisecond
      // runs first: the next scroll then had nobody listening. An awaited
      // `act` waits a macrotask queued behind that task.
      await act(async () => {});
    };
    const scrollTo = (top: number) => {
      linkTop = top;
      act(() => {
        fireEvent.scroll(pane);
      });
    };
    return { view, pane, link, card, open, scrollTo };
  };

  it("opens 8px below its link", async ({ expect }) => {
    const { card, open } = await setup();

    await open();

    expect(card()!.style.top).toBe("228px");
    expect(card()!.style.left).toBe("40px");
  });

  it("moves with its link when the folio scrolls", async ({ expect }) => {
    const { card, open, scrollTo } = await setup();
    await open();

    scrollTo(90);
    expect(card()!.style.top).toBe("118px");

    scrollTo(310);
    expect(card()!.style.top).toBe("338px");
  });

  // #Q4687: a link near the bottom of the screen, as the assistant's latest
  // reply is, drew its card past the bottom edge.
  it("opens above its link when it would run past the bottom", async ({
    expect,
  }) => {
    const { pane, card, open, scrollTo } = await setup();
    pane.getBoundingClientRect = () => rectOf(0, window.innerHeight, 800);
    await open();
    Object.defineProperty(card()!, "offsetHeight", { value: 100 });

    scrollTo(window.innerHeight - 68);
    expect(card()!.style.top).toBe(`${window.innerHeight - 68 - 8 - 100}px`);

    // Back where it fits below: below.
    scrollTo(200);
    expect(card()!.style.top).toBe("228px");
  });

  it("closes once its link scrolls out of the pane", async ({ expect }) => {
    const { card, open, scrollTo } = await setup();
    await open();

    // Still touching the pane's top edge: kept.
    scrollTo(-10);
    expect(card()).not.toBeNull();

    // Wholly above it: gone, rather than pinned to the edge.
    scrollTo(-20);
    expect(card()).toBeNull();
  });

  it("closes once its link scrolls below the pane", async ({ expect }) => {
    const { card, open, scrollTo } = await setup();
    await open();

    scrollTo(500);
    expect(card()).toBeNull();
  });

  it("still closes when the pointer leaves the link", async ({ expect }) => {
    const { view, link, card, open } = await setup();
    await open();

    fireEvent.mouseOut(link, { relatedTarget: view.getByTestId("prose") });

    await waitFor(() => expect(card()).toBeNull());
  });

  it("stays open while the pointer crosses onto the card", async ({
    expect,
  }) => {
    const { link, card, open } = await setup();
    await open();

    fireEvent.mouseOut(link, { relatedTarget: card() });
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(card()).not.toBeNull();
  });
});

/**
 * A pointer crossing a list with a card open (#Q6376): the card moves only to
 * a link the pointer rests on, so a sweep does not read every quest it meets.
 */
describe("the wiki-link hover card, over a list of references", () => {
  const LINKS = 12;
  let alepha: Alepha | undefined;
  let reads: number[] = [];

  class CountingLinkProvider extends LinkProvider {
    // matches the real client's own loose virtual-action shape
    override client(): any {
      return virtualClientFake({
        getQuestByShortId: async (request: { params: { shortId: number } }) => {
          reads.push(performance.now());
          return {
            shortId: request.params.shortId,
            title: `Quest ${request.params.shortId}`,
            metadata: {
              status: "todo",
              objectivesProgress: { completed: 0, waived: 0, total: 0 },
            },
          };
        },
      });
    }
  }

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    reads = [];
  });

  const wait = (ms: number) =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const setup = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with({ provide: LinkProvider, use: CountingLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(WorkShell);
    await alepha.start();
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <WikiLinkHoverProvider
          projectId={1}
          projectSlug="acme"
          attachments={[]}
        >
          <ul>
            {Array.from({ length: LINKS }, (_, index) => (
              <li key={index}>
                <a
                  data-testid={`link-${index}`}
                  href={`/acme/quests/${index + 1}`}
                >
                  #Q{index + 1}
                </a>
              </li>
            ))}
          </ul>
        </WikiLinkHoverProvider>
      </AlephaContext.Provider>,
    );
    const link = (index: number) => view.getByTestId(`link-${index}`);
    for (let index = 0; index < LINKS; index += 1) {
      link(index).getBoundingClientRect = () =>
        rectOf(100 + index * 20, 120 + index * 20, 160);
    }
    const card = () =>
      document.querySelector<HTMLElement>('[data-slot="wiki-link-hover-card"]');
    const move = (from: number, to: number) => {
      fireEvent.mouseOut(link(from), { relatedTarget: link(to) });
      fireEvent.mouseOver(link(to), { relatedTarget: link(from) });
    };
    // The card opens on the last link.
    fireEvent.mouseOver(link(LINKS - 1));
    await waitFor(() =>
      expect(card()?.textContent).toContain(`Quest ${LINKS}`),
    );
    return { link, card, move };
  };

  /**
   * The most reads in any two seconds, as `ui.repeated-action` counts them.
   */
  const busiest = () =>
    Math.max(
      ...reads.map(
        (start) =>
          reads.filter((at) => at >= start && at < start + 2_000).length,
      ),
    );

  it.each([120, 200, 280])(
    "stays within the limit of repeated reads at %i ms a link",
    async (pause) => {
      const { card, move } = await setup();

      for (let index = LINKS - 1; index > 0; index -= 1) {
        move(index, index - 1);
        await wait(pause);
        expect(card()).not.toBeNull();
      }

      expect(busiest()).toBeLessThanOrEqual(6);
      // And the link it stops on is the one shown.
      await waitFor(() => expect(card()?.textContent).toMatch(/Quest 1(?!\d)/));
    },
  );

  it("shows the preview of a neighbour it rests on, without closing in between", async () => {
    const { card, move } = await setup();
    let closed = false;
    const observer = new MutationObserver(() => {
      if (!card()) closed = true;
    });
    observer.observe(document.body, { childList: true, subtree: true });

    move(LINKS - 1, LINKS - 2);
    await waitFor(() => expect(card()?.textContent).toContain("Quest 11"));
    observer.disconnect();

    expect(closed).toBe(false);
    expect(reads).toHaveLength(2);
  });

  it("keeps the card it has when the pointer comes back to its link", async () => {
    const { card, move } = await setup();

    move(LINKS - 1, LINKS - 2);
    await wait(100);
    move(LINKS - 2, LINKS - 1);
    await wait(500);

    expect(card()?.textContent).toContain("Quest 12");
    expect(reads).toHaveLength(1);
  });
});
