import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n, ResourceRailRegistry } from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { $inject, Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import {
  type QuestResource,
  questResourceSchema,
} from "../../../../../api/schemas/questResourceSchema.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import QuestViewRail, { type QuestViewRailProps } from "./QuestViewRail.tsx";

/**
 * The rail's action rows (#Q6526): each says what it does in a tooltip, on
 * focus as on hover, and a disabled one too.
 */
class Routes {
  quest = $page({
    name: "projectQuest",
    path: "/quests/:shortId",
    component: () => null,
  });
  epic = $page({
    name: "projectEpic",
    path: "/epics/:epicNumber",
    component: () => null,
  });
}

class Links extends LinkProvider {
  protected readonly faker = $inject(FakeProvider);

  /**
   * Every action answers `[]` and may be called, so Edit and Duplicate are
   * drawn beside the rows the page's own props drive.
   */
  override client(): any {
    const empty: any = async () => [];
    empty.can = () => true;
    return new Proxy({} as Record<string, unknown>, { get: () => empty });
  }

  public quest(over: Partial<QuestResource>): QuestResource {
    const generated = this.faker.generate(questResourceSchema);
    return {
      ...generated,
      id: 1,
      shortId: 1,
      projectId: 1,
      title: "Ship it",
      commits: [],
      pullRequests: undefined,
      tags: [],
      epicId: undefined,
      acceptedAt: undefined,
      acceptedBy: undefined,
      completedAt: undefined,
      shelvedAt: undefined,
      heldAt: undefined,
      draftAt: undefined,
      ...over,
      metadata: { ...generated.metadata, status: "todo", ...over.metadata },
    };
  }
}

const AT = "2026-12-29T10:00:00.000Z";

const status = (value: string) =>
  ({ status: value }) as unknown as QuestResource["metadata"];

describe("QuestViewRail actions", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    over: Partial<QuestResource>,
    props: Partial<QuestViewRailProps> = {},
    lang = "en",
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(ResourceRailRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ title: "Alepha", slug: "alepha", capabilities: [] }),
    );
    const noop = () => {};
    render(
      <AlephaContext.Provider value={alepha}>
        <QuestViewRail
          quest={alepha.inject(Links).quest(over)}
          onUpdate={noop}
          onShelve={noop}
          onUnshelve={noop}
          onHold={noop}
          onUnhold={noop}
          onUnassign={noop}
          onReady={noop}
          onDraft={noop}
          {...props}
        />
      </AlephaContext.Provider>,
    );
  };

  /**
   * What the tooltip of a row says once the row has the focus.
   */
  const tooltipOf = async (name: string) => {
    act(() => screen.getByRole("button", { name }).focus());
    const tooltip = await waitFor(() => {
      const all = document.querySelectorAll(
        '[data-slot="tooltip-content"][data-open]',
      );
      if (all.length !== 1) throw new AlephaError(`${all.length} tooltips`);
      return all[0];
    });
    return tooltip.textContent;
  };

  it("explains every action of a quest to do", async ({ expect }) => {
    await mount({});

    expect(await tooltipOf("Edit")).toContain("Change the title");
    expect(await tooltipOf("Duplicate")).toContain("a copy of this one");
    expect(await tooltipOf("Mark as draft")).toContain(
      "nobody can accept it until it is marked ready",
    );
    expect(await tooltipOf("Put on hold")).toContain("waiting on something");
    expect(await tooltipOf("Shelve")).toContain("Out of scope");
  });

  it("explains the rows that take their place", async ({ expect }) => {
    await mount({ draftAt: AT, metadata: status("draft") });
    expect(await tooltipOf("Mark as ready")).toContain("Ready to be taken");
    cleanup();
    await alepha?.stop();

    await mount({ heldAt: AT, acceptedAt: AT, metadata: status("on_hold") });
    expect(await tooltipOf("Lift hold")).toContain("No longer blocked");
    expect(await tooltipOf("Unassign")).toContain("Back to the backlog");
    cleanup();
    await alepha?.stop();

    await mount({ shelvedAt: AT, metadata: status("shelved") });
    expect(await tooltipOf("Unshelve")).toContain("Back in scope");
  });

  it("explains them in French", async ({ expect }) => {
    await mount({}, {}, "fr");

    expect(await tooltipOf("Mettre de côté")).toContain("Hors du périmètre");
  });

  it("still explains a disabled action, which a click does not run", async ({
    expect,
  }) => {
    let held = 0;
    await mount({}, { holdDisabled: true, onHold: () => held++ });

    const row = screen.getByRole("button", { name: "Put on hold" });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.hasAttribute("disabled")).toBe(false);
    expect(await tooltipOf("Put on hold")).toContain("waiting on something");
    fireEvent.click(row);
    expect(held).toBe(0);
  });
});
