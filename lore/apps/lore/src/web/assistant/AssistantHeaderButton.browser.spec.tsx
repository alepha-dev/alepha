import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  clearModeHistory,
  currentProjectAtom,
  I18n,
  rememberModePath,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import AssistantHeaderButton from "./AssistantHeaderButton.tsx";
import {
  assistantActivityAtom,
  assistantOpenAtom,
} from "./assistantOpenAtom.ts";

class Routes {
  projectDashboard = $page({
    name: "projectDashboard",
    path: "/:projectSlug",
    component: () => null,
  });
  projectQuests = $page({
    name: "projectQuests",
    path: "/:projectSlug/quests",
    component: () => null,
  });
  projectAgents = $page({
    name: "projectAgents",
    path: "/:projectSlug/agents",
    component: () => null,
  });
}

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getAssistantStatus: async () => ({
        enabled: true,
        allowed: true,
      }),
    });
  }
}

describe("AssistantHeaderButton (#Q5580)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    clearModeHistory();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async (path: `/${string}`) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactAuth)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ slug: "acme", capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const router = alepha.inject(ReactRouter<Routes>);
    await router.push(path);
    return { alepha, router };
  };

  it("toggles the floating card on Project routes and shows running/waiting/unread activity states", async ({
    expect,
  }) => {
    const { alepha: a } = await boot("/acme");
    // Simulate signed-in user for `useAssistantStatus`.
    a.store.set("alepha.security.user" as any, { id: "u1", roles: ["user"] });
    a.store.set(assistantActivityAtom, "running");

    render(
      <AlephaContext.Provider value={a}>
        <AssistantHeaderButton />
      </AlephaContext.Provider>,
    );

    const button = await screen.findByTestId("assistant-button");
    expect(button.getAttribute("data-activity")).toBe("running");
    // No spinning ring (#Q5819): the rail's Agents dot says it runs.
    expect(screen.queryByTestId("assistant-button-ring")).toBeNull();
    expect(screen.queryByTestId("assistant-button-dot")).toBeNull();

    fireEvent.click(button);
    expect(a.store.get(assistantOpenAtom)).toBe(true);
  });

  it("suppresses unread dot on an Agents route and floats back to the remembered Project page on click", async ({
    expect,
  }) => {
    rememberModePath("acme", "project", "/acme/quests");
    const { alepha: a, router } = await boot("/acme/agents");
    a.store.set("alepha.security.user" as any, { id: "u1", roles: ["user"] });
    a.store.set(assistantActivityAtom, "unread");

    render(
      <AlephaContext.Provider value={a}>
        <AssistantHeaderButton />
      </AlephaContext.Provider>,
    );

    const button = await screen.findByTestId("assistant-button");
    expect(button.getAttribute("data-activity")).toBe("idle");
    expect(screen.queryByTestId("assistant-button-dot")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Float over project");

    fireEvent.click(button);
    expect(a.store.get(assistantOpenAtom)).toBe(true);
    await waitFor(() => {
      expect(router.pathname).toBe("/acme/quests");
    });
  });
});
