import { Toaster } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import { ElementReferenceRegistry, I18n } from "@lore/core/web";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, beforeAll, describe, it } from "vitest";

import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import QuestCreate from "./QuestCreate.tsx";

/**
 * Stands in for the HTTP-backed `useClient()`, the substitution seam
 * `QuestDependencyPicker.browser.spec.tsx` uses. Every action the form reads
 * on mount answers empty, and every permission check answers yes, so both
 * halves of the split button render enabled.
 */
class FakeLinkProvider extends LinkProvider {
  /**
   * Every `createQuest` body, so a spec reads what the form sent.
   */
  static created: Array<Record<string, unknown>> = [];

  /**
   * Why `acceptQuest` is refused, when it is.
   */
  static refusal: string | undefined;

  static areasFail = false;

  // matches the real client's own loose virtual-action shape
  override client(): any {
    const action = (result: unknown) =>
      Object.assign(async () => result, { can: () => true });

    return {
      createQuest: Object.assign(
        async (req: { body: Record<string, unknown> }) => {
          FakeLinkProvider.created.push(req.body);
          return { id: 1, shortId: 1, area: req.body.area };
        },
        { can: () => true },
      ),
      acceptQuest: Object.assign(
        async () => {
          if (FakeLinkProvider.refusal) {
            throw new AlephaError(FakeLinkProvider.refusal);
          }
          return { id: 1, shortId: 1 };
        },
        { can: () => true },
      ),
      updateQuestById: action({}),
      listQuestTags: action([]),
      getQuests: action({ content: [] }),
      getAreas: Object.assign(
        async () => {
          if (FakeLinkProvider.areasFail) throw new AlephaError("offline");
          return [];
        },
        { can: () => true },
      ),
    };
  }
}

/**
 * Records where the form navigates instead of going there.
 */
class RecordingRouter extends ReactRouter<any> {
  static pushed: Array<{ to: string; params?: Record<string, unknown> }> = [];

  // the real one is typed over every registered page
  override async push(to: any, options?: any): Promise<void> {
    RecordingRouter.pushed.push({ to, params: options?.params });
  }
}

/**
 * The create button is a split button: "Create quest", and a chevron opening
 * a menu of "Create and accept" and, on a loose quest, "Create as draft".
 *
 * The chevron used to carry the menu item's own label. It read as a button
 * that creates and accepts, while a click on it only opens the menu: a screen
 * reader announced an action that did not happen, and a click by name landed
 * on the wrong control.
 */
describe("QuestCreate", () => {
  let alepha: Alepha | undefined;

  // The Priority and Size pickers measure their thumb with a ResizeObserver,
  // which jsdom does not ship.
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    FakeLinkProvider.created = [];
    FakeLinkProvider.refusal = undefined;
    FakeLinkProvider.areasFail = false;
    RecordingRouter.pushed = [];
  });

  const mount = async (
    extra: Partial<Parameters<typeof QuestCreate>[0]> = {},
  ) => {
    // The substitution comes first: the router module resolves `LinkProvider`,
    // and a substitution after it is refused as too late.
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with({ provide: ReactRouter, use: RecordingRouter })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    // The description editor reads it, and the container locks at start.
    alepha.inject(ElementReferenceRegistry);
    await alepha.start();

    return render(
      <AlephaContext.Provider value={alepha}>
        <QuestCreate
          project={projectFixture()}
          onSubmit={() => {}}
          onCreated={() => {}}
          {...extra}
        />
        <Toaster />
      </AlephaContext.Provider>,
    );
  };

  it("names the chevron after what it does, opening more options", async ({
    expect,
  }) => {
    await mount();

    const chevron = await screen.findByRole("button", {
      name: "More create options",
    });
    expect(chevron.getAttribute("type")).toBe("button");
  });

  it("leaves 'Create and accept' to the menu item alone", async ({
    expect,
  }) => {
    await mount();

    await screen.findByRole("button", { name: "Create quest" });
    expect(screen.queryByRole("button", { name: "Create and accept" })).toBe(
      null,
    );
  });

  /**
   * "Create as draft" (#E178) is a loose quest's: a quest filed into an
   * epic as it is created takes its draft from the epic, and the server
   * refuses `draft: true` under a ready one.
   */
  const menuItems = async () => {
    fireEvent.click(
      await screen.findByRole("button", { name: "More create options" }),
    );
    await screen.findAllByRole("menuitem");
    return screen.getAllByRole("menuitem").map((it) => it.textContent);
  };

  it("offers 'Create as draft' on a loose quest", async ({ expect }) => {
    await mount();

    expect(await menuItems()).toEqual(["Create and accept", "Create as draft"]);
  });

  it("does not offer 'Create as draft' when the quest is filed into an epic", async ({
    expect,
  }) => {
    await mount({ intoEpic: true });

    expect(await menuItems()).toEqual(["Create and accept"]);
  });

  it("does not offer 'Create and accept' in a draft release, which its picker marks (#Q6382)", async ({
    expect,
  }) => {
    const release = (id: number, tag: string, draftAt?: string) => ({
      id,
      number: id,
      projectId: 1,
      tag,
      title: tag,
      description: "",
      draftAt,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      progress: { completed: 0, inProgress: 0, shelved: 0, total: 0 },
    });
    await mount({
      project: projectFixture({
        capabilities: ["plan"],
        options: { plan: { releases: true } },
      }),
      quest: { releaseId: 2 },
    });
    await act(async () => {
      alepha!.store.set(currentReleasesAtom, [
        release(1, "1.0.0"),
        release(2, "2.0.0", "2026-12-02T00:00:00.000Z"),
      ]);
    });

    expect(await menuItems()).toEqual(["Create as draft"]);
    expect(document.body.textContent).toContain("2.0.0 (draft)");
  });

  it("sends draft: true from 'Create as draft', and nothing from 'Create quest'", async ({
    expect,
  }) => {
    await mount({ quest: { title: "Sketch", area: "lore" } });

    await menuItems();
    fireEvent.click(screen.getByRole("menuitem", { name: "Create as draft" }));
    await waitFor(() => expect(FakeLinkProvider.created).toHaveLength(1));
    expect(FakeLinkProvider.created[0]?.draft).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Create quest" }));
    await waitFor(() => expect(FakeLinkProvider.created).toHaveLength(2));
    expect(FakeLinkProvider.created[1]).not.toHaveProperty("draft");
  });

  /**
   * The quest exists once created (#Q6324): a refused accept used to leave
   * the form open, and submitting again filed the quest twice.
   */
  it("closes the form and opens the quest when its accept is refused, saying why", async ({
    expect,
  }) => {
    FakeLinkProvider.refusal = "Quest #7 must be completed first";
    const calls: string[] = [];
    const project = projectFixture();
    await mount({
      project,
      quest: { title: "Blocked", area: "lore" },
      onSubmit: () => calls.push("submit"),
      onCreated: async () => {
        await Promise.resolve();
        calls.push("created");
      },
    });

    await menuItems();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Create and accept" }),
    );

    await waitFor(() =>
      expect(RecordingRouter.pushed).toEqual([
        {
          to: "projectQuest",
          params: { projectSlug: project.slug, shortId: "1" },
        },
      ]),
    );
    expect(calls).toEqual(["submit", "created"]);
    expect(FakeLinkProvider.created).toHaveLength(1);
    await screen.findByText("Quest #Q1 created, but not accepted");
    await screen.findByText("Quest #7 must be completed first");
  });

  it("opens nothing when onCreated did not keep the refused quest", async ({
    expect,
  }) => {
    FakeLinkProvider.refusal = "Quest #7 must be completed first";
    const calls: string[] = [];
    await mount({
      quest: { title: "Dropped", area: "lore" },
      onCreated: () => {
        calls.push("created");
        return false;
      },
    });

    await menuItems();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Create and accept" }),
    );
    await waitFor(() => expect(calls).toEqual(["created"]));
    expect(RecordingRouter.pushed).toEqual([]);
  });

  it("closes the form when only the refresh of a new area fails", async ({
    expect,
  }) => {
    FakeLinkProvider.areasFail = true;
    const calls: string[] = [];
    await mount({
      quest: { title: "New area", area: "brand-new" },
      onSubmit: () => calls.push("submit"),
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Create quest" }),
    );
    await waitFor(() => expect(calls).toEqual(["submit"]));
    expect(FakeLinkProvider.created).toHaveLength(1);
  });

  it("leaves the page to onCreated when the accept went through", async ({
    expect,
  }) => {
    const calls: string[] = [];
    await mount({
      quest: { title: "Free", area: "lore" },
      onCreated: () => {
        calls.push("created");
      },
    });

    await menuItems();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Create and accept" }),
    );
    await waitFor(() => expect(calls).toEqual(["created"]));
    expect(RecordingRouter.pushed).toEqual([]);
  });
});
