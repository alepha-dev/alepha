import type { NavGroup } from "@alepha/ui/shell";
import { ChatI18n } from "@lore/chat/web";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  projectNavAtom,
  ProjectViewNavPublisher,
  I18n,
} from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import { PlanI18n } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { RememberI18n } from "@lore/remember/web";
import type { AppInstanceResource } from "@lore/ship/schemas";
import { ShipI18n } from "@lore/ship/web";
import { currentInstancesAtom, DeployShell } from "@lore/ship/web";
import { render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { describe, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";

class Routes {
  app = $page({
    name: "app",
    path: "/:projectSlug/apps/:app/:env",
    component: () => null,
  });
  /**
   * The project root, which the Notifications entry links with
   * `?account=inbox` since the list moved into the account dialog (#Q3564).
   */
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
}

const aProject = projectFixture({ title: "Alepha", slug: "alepha" });

let seq = 0;
const anInstance = (app: string, env: string): AppInstanceResource =>
  ({
    id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
    projectId: 1,
    app,
    env,
    ephemeral: false,
    createdAt: "2026-08-01T10:00:00.000Z",
    updatedAt: "2026-08-01T10:00:00.000Z",
  }) as AppInstanceResource;

/**
 * The sidebar as `ProjectView` builds it since #1771: Apps is one entry with a
 * destination of its own and no children.
 */
const aNav: NavGroup[] = [
  {
    items: [
      { label: "Quests", href: "/alepha/quests" },
      { label: "Apps", href: "/alepha/apps" },
    ],
  },
];

describe("what the palette is offered", () => {
  const mount = async (instances: AppInstanceResource[] | undefined) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(PlanI18n);
    alepha.inject(RememberI18n);
    alepha.inject(ShipI18n);
    alepha.inject(PlanRequirementsI18n);
    alepha.inject(ChatI18n);
    alepha.inject(PromptsI18n);
    // Deploy registers the instance rows (#E75, #Q2624).
    alepha.inject(DeployShell);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    alepha.store.set(currentProjectAtom, aProject);
    alepha.store.set(currentInstancesAtom, instances);

    render(
      <AlephaContext.Provider value={alepha}>
        <ProjectViewNavPublisher nav={aNav} />
      </AlephaContext.Provider>,
    );

    return alepha;
  };

  /**
   * ⚠️ The regression this spec exists for. Instances used to BE sidebar
   * children, so flattening the nav produced them for free; #1771 collapsed
   * that group, and without an explicit append every app would have dropped out
   * of ⌘K in the same commit that removed them from the sidebar, leaving the
   * list page as the only door to one.
   */
  it("keeps instances after the sidebar stopped listing them", async ({
    expect,
  }) => {
    const alepha = await mount([
      anInstance("acme", "production"),
      anInstance("acme", "east-production"),
    ]);

    await waitFor(() =>
      expect(alepha.store.get(projectNavAtom)).toEqual([
        { label: "Quests", href: "/alepha/quests", kind: "page" },
        { label: "Apps", href: "/alepha/apps", kind: "page" },
        // Not in the `nav` this spec passes, and that is the point: it comes
        // from the publisher's own third source, because the rail no longer
        // carries it.
        {
          label: "Notifications",
          href: "/alepha?account=inbox",
          kind: "page",
        },
        {
          label: "acme / production",
          href: "/alepha/apps/acme/production",
          kind: "app",
        },
        {
          label: "acme / east-production",
          href: "/alepha/apps/acme/east-production",
          kind: "app",
        },
      ]),
    );
  });

  it("renders both halves, so siblings are not identical rows", async ({
    expect,
  }) => {
    // `matchProjectNav` matches on the label, so typing `east` has to find one.
    const alepha = await mount([
      anInstance("acme", "production"),
      anInstance("acme", "staging"),
    ]);

    await waitFor(() => {
      const labels = (alepha.store.get(projectNavAtom) ?? [])
        .filter((entry) => entry.kind === "app")
        .map((entry) => entry.label);
      expect(labels).toEqual(["acme / production", "acme / staging"]);
    });
  });

  it("keeps Notifications, which the sidebar no longer offers", async ({
    expect,
  }) => {
    // ⚠️ The same regression as the instances above, one epic later: the rail
    // entry went (feedback #P2127), the bell is not a search result, and
    // without this append ⌘K would have lost the page in the same commit.
    const alepha = await mount([]);

    await waitFor(() =>
      expect(alepha.store.get(projectNavAtom)).toContainEqual({
        label: "Notifications",
        href: "/alepha?account=inbox",
        kind: "page",
      }),
    );
  });

  it("offers pages only when the list could not be read", async ({
    expect,
  }) => {
    // `undefined` is the could-not-read state. Offering nothing is the honest
    // answer in the palette; the list page is where it says why.
    const alepha = await mount(undefined);

    await waitFor(() =>
      expect(
        (alepha.store.get(projectNavAtom) ?? []).filter(
          (entry) => entry.kind === "app",
        ),
      ).toEqual([]),
    );
  });
});
