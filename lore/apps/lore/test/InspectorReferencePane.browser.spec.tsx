import { TooltipProvider } from "@alepha/ui";
import { ChatI18n } from "@lore/chat/web";
import { virtualClientFake } from "@lore/core/testing";
import {
  I18n,
  InspectorReferencePane,
  LoreViewer,
  sidePanelAtom,
  useInspectorReference,
} from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import { PlanI18n, WorkShell } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { KnowledgeShell, RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";
import AssistantHarnessInspector from "@/web/assistant/AssistantHarnessInspector.tsx";

const MOCK_QUEST = {
  id: 101,
  shortId: 42,
  projectId: 1,
  title: "Dock reference reader",
  description: "Read-only preview with a link to [[#F12]].",
  priority: "high",
  area: "lore/ui",
  objectives: [
    { id: 0, title: "Show objectives", completed: true },
    { id: 1, title: "Show discussion", completed: false },
    {
      id: 2,
      title: "Skip inline edit",
      completed: false,
      waivedReason: "Read only",
    },
  ],
  updatedAt: "2026-12-18T10:00:00.000Z",
  metadata: {
    status: "in_progress",
    objectivesProgress: { completed: 1, waived: 1, total: 3 },
    totalTimeSpent: 0,
  },
};

const MOCK_QUEST_COMMENTS = [
  {
    id: 501,
    questId: 101,
    body: "Looks good for Chat and Agents.",
    authorId: "u1",
    createdAt: "2026-12-18T10:05:00.000Z",
  },
];

const MOCK_FOLIO = {
  id: 201,
  shortId: 12,
  projectId: 1,
  title: "Sidebar modes design",
  summary: "Three modes and the floating agent.",
  content: "Full folio markdown body for the inspector.",
  protected: false,
};

const MOCK_PROTECTED_FOLIO = {
  id: 202,
  shortId: 13,
  projectId: 1,
  title: "Secret folio",
  content: "Should never render",
  protected: true,
};

const MOCK_EPIC = {
  id: 301,
  number: 5,
  projectId: 1,
  title: "Three sidebar modes",
  description: "Unify Project, Chat and Agents.",
  status: "in_progress",
  progress: { completed: 2, inProgress: 1, shelved: 0, total: 3 },
  questCount: 3,
};

class MockLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getQuestByShortId: async ({
        params,
      }: {
        params: { shortId: number };
      }) => {
        if (params.shortId === 42) return MOCK_QUEST;
        throw new Error("not found");
      },
      listQuestComments: async () => MOCK_QUEST_COMMENTS,
      getByShortId: async ({ params }: { params: { shortId: number } }) => {
        if (params.shortId === 12) return MOCK_FOLIO;
        if (params.shortId === 13) return MOCK_PROTECTED_FOLIO;
        throw new Error("not found");
      },
      getEpicByNumber: async ({ params }: { params: { number: number } }) => {
        if (params.number === 5) return MOCK_EPIC;
        throw new Error("not found");
      },
      getQuests: async ({
        query,
      }: {
        query?: { status?: string; epic?: number };
      }) => ({
        content:
          query?.status === "shelved"
            ? []
            : query?.epic === 301
              ? [MOCK_QUEST]
              : [],
      }),
      getProjectUsers: async () => [
        { id: "u1", username: "alice", firstName: "Alice" },
      ],
      listFolioTitles: async () => [
        { id: 201, shortId: 12, title: "Sidebar modes design" },
        { id: 202, shortId: 13, title: "Secret folio" },
      ],
      listQuestTitles: async () => [
        { id: 101, shortId: 42, title: "Dock reference reader" },
      ],
      listEpicTitles: async () => [
        { id: 301, number: 5, title: "Three sidebar modes" },
      ],
      listFeedbackTitles: async () => [
        { id: 401, shortId: 7, title: "Feedback item" },
      ],
      listReleaseTitles: async () => [{ id: 501, number: 1, tag: "v1.0.0" }],
    });
  }
}

interface HarnessProps {
  surface?: "chat" | "agents";
  enabled?: boolean;
  initialOpen?: boolean;
  markdown?: string;
}

const ReferenceHarness = (props: HarnessProps) => {
  const [inspectorOpen, setInspectorOpen] = useState(props.initialOpen ?? true);
  const enabled = props.enabled ?? true;
  const refPanel = useInspectorReference({
    surface: props.surface ?? "chat",
    projectId: 1,
    projectSlug: "acme",
    enabled,
    onOpen: () => setInspectorOpen(true),
  });

  return (
    <div>
      <div data-testid="conversation-body">
        <LoreViewer
          element={{ kind: "chat", projectId: 1, projectSlug: "acme" }}
          content={
            props.markdown ??
            "See [#Q42](/acme/quests/42), [#F12](/acme/folios/12), [#F13](/acme/folios/13), [#E5](/acme/epics/5), [#P7](/acme/feedback?feedback=7), and [#R1](/acme/releases/v1.0.0)."
          }
          onReferenceClick={enabled ? refPanel.openHref : undefined}
        />
      </div>
      <div
        data-testid="inspector-state"
        data-open={inspectorOpen ? "true" : "false"}
      >
        {inspectorOpen &&
          (refPanel.active ? (
            <InspectorReferencePane
              reference={refPanel.active}
              onBack={refPanel.close}
              onOpenReference={refPanel.openHref}
              onClose={() => setInspectorOpen(false)}
            />
          ) : (
            <div data-testid="default-tabs">Default Tabs</div>
          ))}
      </div>
    </div>
  );
};

class TestRoutes {
  home = $page({ name: "home", path: "/", component: () => null });
  quest = $page({
    name: "quest",
    path: "/:projectSlug/quests/:shortId",
    component: () => null,
  });
  folio = $page({
    name: "folio",
    path: "/:projectSlug/folios/:shortId",
    component: () => null,
  });
  epic = $page({
    name: "epic",
    path: "/:projectSlug/epics/:number",
    component: () => null,
  });
  feedback = $page({
    name: "feedback",
    path: "/:projectSlug/feedback",
    component: () => null,
  });
  release = $page({
    name: "release",
    path: "/:projectSlug/releases/:tag",
    component: () => null,
  });
}

describe("InspectorReferencePane (#Q5583)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with({ provide: LinkProvider, use: MockLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(PlanI18n);
    alepha.inject(RememberI18n);
    alepha.inject(ShipI18n);
    alepha.inject(PlanRequirementsI18n);
    alepha.inject(ChatI18n);
    alepha.inject(PromptsI18n);
    alepha.inject(KnowledgeShell);
    alepha.inject(WorkShell);
    alepha.inject(TestRoutes);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return alepha;
  };

  it("opens quest, folio, and epic read views in the inspector with Back and Open, and expands a collapsed inspector", async () => {
    const app = await boot();
    const view = render(
      <AlephaContext.Provider value={app}>
        <ReferenceHarness initialOpen={false} />
      </AlephaContext.Provider>,
    );

    expect(view.getByTestId("inspector-state").getAttribute("data-open")).toBe(
      "false",
    );

    // 1. Plain click on #Q42 opens collapsed inspector and renders QuestReferencePanel
    const questLink = view.getByRole("link", { name: "#Q42" });
    const questClick = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });
    fireEvent(questLink, questClick);
    expect(questClick.defaultPrevented).toBe(true);

    expect(view.getByTestId("inspector-state").getAttribute("data-open")).toBe(
      "true",
    );
    expect(view.getByTestId("inspector-reference-label").textContent).toBe(
      "#Q42",
    );
    expect(
      view.getByTestId("inspector-reference-open").getAttribute("href"),
    ).toBe("/acme/quests/42");
    expect(app.store.get(sidePanelAtom)).toEqual({ panel: "reference" });

    await waitFor(() => {
      expect(view.getByTestId("quest-reference-panel").textContent).toContain(
        "Dock reference reader",
      );
      expect(
        view.getByTestId("quest-reference-objectives").textContent,
      ).toContain("Show objectives");
      expect(
        view.getByTestId("quest-reference-objectives").textContent,
      ).toContain("Waived");
      expect(
        view.getByTestId("quest-reference-discussion").textContent,
      ).toContain("Looks good for Chat and Agents.");
    });

    // 2. Clicking #F12 replaces the view with FolioReferencePanel
    const conversation = within(view.getByTestId("conversation-body"));
    fireEvent.click(conversation.getByRole("link", { name: "#F12" }));
    await waitFor(() => {
      expect(view.getByTestId("inspector-reference-label").textContent).toBe(
        "#F12",
      );
      expect(
        view.getByTestId("inspector-reference-open").getAttribute("href"),
      ).toBe("/acme/folios/12");
      expect(view.getByTestId("folio-reference-panel").textContent).toContain(
        "Sidebar modes design",
      );
      expect(view.getByTestId("folio-reference-panel").textContent).toContain(
        "Full folio markdown body for the inspector.",
      );
    });

    // Protected folio shows notice, never leaks content
    fireEvent.click(conversation.getByRole("link", { name: "#F13" }));
    await waitFor(() => {
      expect(view.getByTestId("inspector-reference-label").textContent).toBe(
        "#F13",
      );
      expect(view.getByTestId("folio-reference-panel").textContent).toContain(
        "Protected folio",
      );
      expect(
        view.getByTestId("folio-reference-panel").textContent,
      ).not.toContain("Should never render");
    });

    // 3. Clicking #E5 replaces the view with EpicReferencePanel and its quest list
    fireEvent.click(conversation.getByRole("link", { name: "#E5" }));
    await waitFor(() => {
      expect(view.getByTestId("inspector-reference-label").textContent).toBe(
        "#E5",
      );
      expect(
        view.getByTestId("inspector-reference-open").getAttribute("href"),
      ).toBe("/acme/epics/5");
      expect(view.getByTestId("epic-reference-panel").textContent).toContain(
        "Three sidebar modes",
      );
      expect(view.getByTestId("epic-reference-quests").textContent).toContain(
        "#Q42",
      );
      expect(view.getByTestId("epic-reference-quests").textContent).toContain(
        "Dock reference reader",
      );
    });

    // Clicking a quest row inside the epic panel switches to that quest in place
    const nestedQuest = view
      .getByTestId("epic-reference-quests")
      .querySelector("a")!;
    fireEvent.click(nestedQuest);
    await waitFor(() => {
      expect(view.getByTestId("inspector-reference-label").textContent).toBe(
        "#Q42",
      );
    });

    // Back returns to default tabs and clears sidePanelAtom
    fireEvent.click(view.getByTestId("inspector-reference-back"));
    await waitFor(() => {
      expect(view.getByTestId("default-tabs")).toBeTruthy();
      expect(app.store.get(sidePanelAtom)).toEqual({});
    });
  });

  it("leaves #P, #R, modifier clicks, middle clicks, and narrow screens to default navigation", async () => {
    const app = await boot();
    const view = render(
      <AlephaContext.Provider value={app}>
        <ReferenceHarness />
      </AlephaContext.Provider>,
    );

    // Inspect defaultPrevented as the click bubbles out of LoreViewer (before
    // AlephaReactRouter's document-level click handler intercepts same-origin
    // links for client-side navigation).
    const prevented: boolean[] = [];
    const host = view.getByTestId("conversation-body");
    host.addEventListener("click", (ev) => {
      prevented.push(ev.defaultPrevented);
      ev.preventDefault();
    });

    // #P7 and #R1 register no panel -> LoreViewer does not prevent default
    fireEvent.click(view.getByRole("link", { name: "#P7" }));
    fireEvent.click(view.getByRole("link", { name: "#R1" }));
    expect(prevented).toEqual([false, false]);
    expect(view.queryByTestId("inspector-reference-pane")).toBeNull();
    prevented.length = 0;

    // Modifier and middle clicks on #Q42 -> LoreViewer does not prevent default
    const questLink = view.getByRole("link", { name: "#Q42" });
    for (const init of [
      { metaKey: true, button: 0 },
      { ctrlKey: true, button: 0 },
      { shiftKey: true, button: 0 },
      { altKey: true, button: 0 },
      { button: 1 },
    ]) {
      fireEvent(
        questLink,
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    }
    expect(prevented).toEqual([false, false, false, false, false]);
    expect(view.queryByTestId("inspector-reference-pane")).toBeNull();
    prevented.length = 0;

    // Narrow screen (enabled=false) -> LoreViewer does not prevent default
    view.rerender(
      <AlephaContext.Provider value={app}>
        <ReferenceHarness enabled={false} />
      </AlephaContext.Provider>,
    );
    fireEvent.click(view.getByRole("link", { name: "#Q42" }));
    expect(prevented).toEqual([false]);
    expect(view.queryByTestId("inspector-reference-pane")).toBeNull();
  });

  it("closes the reference view when another side panel takes sidePanelAtom", async () => {
    const app = await boot();
    const view = render(
      <AlephaContext.Provider value={app}>
        <ReferenceHarness />
      </AlephaContext.Provider>,
    );

    fireEvent.click(view.getByRole("link", { name: "#Q42" }));
    await waitFor(() => {
      expect(view.getByTestId("inspector-reference-pane")).toBeTruthy();
    });

    act(() => {
      app.store.set(sidePanelAtom, { panel: "assistant" });
    });

    await waitFor(() => {
      expect(view.queryByTestId("inspector-reference-pane")).toBeNull();
      expect(view.getByTestId("default-tabs")).toBeTruthy();
    });
  });

  it("replaces PaneTabs in AssistantHarnessInspector and restores the previously selected tab on Back", async () => {
    const app = await boot();

    const AgentsInspectorHarness = () => {
      const refPanel = useInspectorReference({
        surface: "agents",
        projectId: 1,
        projectSlug: "acme",
        enabled: true,
      });
      return (
        <TooltipProvider delay={0}>
          <AssistantHarnessInspector
            projectSlug="acme"
            messages={[
              {
                id: "m1",
                roomId: "r1",
                body: "Checked #Q42",
                references: ["#Q42"],
                mentions: [],
                attachments: [],
                reactions: [],
                createdAt: "2026-12-18T10:00:00.000Z",
              },
            ]}
            onFocusStep={() => {}}
            onRestartWarmSession={() => {}}
            onClose={() => {}}
            reference={refPanel.active}
            onBackReference={refPanel.close}
            onOpenReference={refPanel.openHref}
          />
        </TooltipProvider>
      );
    };

    const view = render(
      <AlephaContext.Provider value={app}>
        <AgentsInspectorHarness />
      </AlephaContext.Provider>,
    );

    // Click #Q42 in Touched tab -> replaces PaneTabs with reference pane
    const touchedRef = view.getByTestId("inspector-touched-ref");
    fireEvent.click(touchedRef);
    await waitFor(() => {
      expect(view.getByTestId("inspector-reference-pane")).toBeTruthy();
      expect(view.queryByTestId("inspector-panel-touched")).toBeNull();
    });

    // Back and Collapse buttons use @alepha/ui Tooltip instead of native title (#Q5608).
    const backBtn = view.getByTestId("inspector-reference-back");
    const collapseBtn = view.getByTestId("inspector-reference-collapse");
    expect(backBtn.hasAttribute("title")).toBe(false);
    expect(backBtn.getAttribute("aria-label")).toBeTruthy();
    expect(collapseBtn.hasAttribute("title")).toBe(false);
    expect(collapseBtn.getAttribute("aria-label")).toBeTruthy();
    fireEvent.focus(backBtn);
    await waitFor(() => {
      const tip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tip?.textContent).toBe(backBtn.getAttribute("aria-label"));
    });
    fireEvent.blur(backBtn);

    // Back restores Touched tab
    fireEvent.click(backBtn);
    await waitFor(() => {
      expect(view.getByTestId("inspector-panel-touched")).toBeTruthy();
    });
  });
});
