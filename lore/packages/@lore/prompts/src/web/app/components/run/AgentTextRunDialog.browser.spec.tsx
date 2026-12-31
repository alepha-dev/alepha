import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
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
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import AgentTextRunDialog from "./AgentTextRunDialog.tsx";

const ROOM = "00000000-0000-4000-8000-0000000000c1";
const JOB = "00000000-0000-4000-8000-0000000000c2";

const world = {
  runs: [] as Array<{ params: unknown; body: Record<string, unknown> }>,
  closed: 0,
};

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      listPromptHosts: async () => ({
        hosts: ["desktop", "vps-1"],
        agents: [],
      }),
      listAgentAccounts: async () => ({
        items: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            name: "team",
            agent: "claude",
            kind: "subscription",
            hint: "abcd",
            createdAt: "2026-11-01T10:00:00.000Z",
            home: { id: 7, title: "Acme" },
            isHome: true,
            isDefault: true,
          },
        ],
      }),
      listProjectAgentHosts: async () => ({ items: [] }),
      runAgent: async (req: {
        params: unknown;
        body: Record<string, unknown>;
      }) => {
        world.runs.push(req);
        return { jobId: JOB, roomId: ROOM, url: `/acme/jobs/${JOB}` };
      },
    });
  }
}

class Routes {
  projectAgentConversation = $page({
    name: "projectAgentConversation",
    path: "/:projectSlug/sessions/:conversationId",
    component: () => null,
  });
  projectJob = $page({
    name: "projectJob",
    path: "/:projectSlug/jobs/:jobId",
    component: () => null,
  });
  projectSettingsAccounts = $page({
    name: "projectSettingsAccounts",
    path: "/:projectSlug/settings/accounts",
    component: () => null,
  });
}

/**
 * Words that are no saved prompt, run on a picked Agent host (#Q5854): what
 * fills core's `AgentTextRunSlot`, for a machine's alerts.
 */
describe("AgentTextRunDialog", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    world.runs = [];
    world.closed = 0;
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("runs the text as an agent job on the chosen host, then opens its session", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentUserAtom, {
      id: "00000000-0000-4000-8000-00000000000a",
      roles: ["user"],
    } as never);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AgentTextRunDialog
            open
            onOpenChange={(open) => {
              if (!open) world.closed++;
            }}
            projectId={7}
            projectSlug="acme"
            title="Fix the alerts of VPS 1"
            text="Machine `vps-1` has the following Bay doctor alerts"
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const dialog = await screen.findByTestId("prompt-run-dialog");
    expect(dialog.textContent).toContain("Fix the alerts of VPS 1");
    expect(dialog.textContent).not.toContain("Run Fix the alerts");

    const hostPicker = await screen.findByRole("combobox", {
      name: /Agent host/,
    });
    fireEvent.click(hostPicker);
    fireEvent.click(await screen.findByRole("option", { name: "vps-1" }));
    await waitFor(() => expect(hostPicker.textContent).toContain("vps-1"));

    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(world.runs).toHaveLength(1));
    expect(world.runs[0].params).toEqual({ projectId: 7 });
    expect(world.runs[0].body).toMatchObject({
      text: "Machine `vps-1` has the following Bay doctor alerts",
      host: "vps-1",
      agentAccount: "team",
    });
    await waitFor(() =>
      expect(alepha!.inject(ReactRouter).pathname).toBe(
        `/acme/sessions/${ROOM}`,
      ),
    );
    expect(world.closed).toBe(1);
  });
});
