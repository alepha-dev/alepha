import { DialogProvider } from "@alepha/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, RuntimeViolationRecorder } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  $page,
  AlephaReactRouter,
  ReactRuntimeRules,
} from "alepha/react/router";
import { HttpClient, MemoryHttpClient } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { userProjectsAtom } from "../../../atoms/userProjectsAtom.ts";
import { I18n } from "../../../services/I18n.ts";
import { PublicUrl } from "../../../services/PublicUrl.ts";
import ProjectSettingsMachinesPage from "./ProjectSettingsMachinesPage.tsx";

const COUNT = 7;

const WRITES = [
  "upgradeMachine",
  "restartMachine",
  "lendMachine",
  "unlendMachine",
  "patchMachineConfig",
];

const machines = Array.from({ length: COUNT }, (_, index) => ({
  id: `00000000-0000-4000-8000-0000000000a${index + 1}`,
  slug: `vps-${index + 1}`,
  createdAt: "2026-12-01T10:00:00.000Z",
  homeProjectId: 7,
  homeProjectSlug: "acme",
  home: true,
  projectIds: [7, 9],
  online: true,
  enrolled: true,
  lastSeenAt: "2026-12-13T10:00:00.000Z",
  version: "1.3.0",
  modules: ["apps"],
  ingress: "caddy",
  targetVersion: "1.4.0",
  upgradable: true,
  configRevision: 0,
  can: { update: true, delete: true, lend: true },
}));

/**
 * The machine writes over `HttpClient`, so each call fires the hook the rule
 * listens to. `written` names the action of each, in order.
 */
class HttpBackedLinkProvider extends LinkProvider {
  protected readonly http = this.alepha.inject(HttpClient);

  public readonly written: string[] = [];

  protected write(name: string) {
    return async (config: unknown, options?: unknown): Promise<unknown> => {
      this.written.push(name);
      await this.http.fetchAction({
        host: "http://localhost",
        action: { method: "POST", path: `/api/${name}/:machine`, schema: {} },
        config,
        options,
      } as never);
      return { commandId: `${name}-${this.written.length}`, version: "1.4.0" };
    };
  }

  override client(): any {
    return virtualClientFake({
      listMachines: async () => ({ items: machines }),
      listProjectAgentHosts: async () => ({ items: [] }),
      ...Object.fromEntries(WRITES.map((name) => [name, this.write(name)])),
    });
  }
}

class Routes {
  machineOverview = $page({
    name: "machineOverview",
    path: "/:projectSlug/machines/:machineSlug",
    component: () => null,
  });
}

describe("bulk machine actions and ui.repeated-action (#Q6438)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    localStorage.clear();
  });

  const show = async () => {
    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: HttpClient, use: MemoryHttpClient })
      .with({ provide: LinkProvider, use: HttpBackedLinkProvider })
      .with(AlephaReact)
      .with(PublicUrl)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n);
    alepha.inject(Routes);
    alepha.inject(ReactRuntimeRules);
    const http = alepha.inject(HttpClient) as MemoryHttpClient;
    for (const name of WRITES) {
      http.on("POST", `http://localhost/api/${name}/:machine`, () => ({}));
    }
    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    const projects = [
      { id: 7, title: "Acme", slug: "acme" },
      { id: 9, title: "Shop", slug: "shop" },
      { id: 11, title: "Crm", slug: "crm" },
    ].map((it) => ({
      ...projectFixture(it),
      areaCount: 0,
      openQuestCount: 0,
      owner: true,
      lastActivityAt: "2026-01-01T00:00:00.000Z",
    }));
    alepha.store.set(userProjectsAtom, {
      projects,
      totalCount: projects.length,
      ownedCount: projects.length,
      maxProjects: 50,
      canCreate: true,
    });
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsMachinesPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("machine-slug")).toHaveLength(COUNT),
    );
    const links = alepha.inject(LinkProvider) as HttpBackedLinkProvider;
    return { links, recorder };
  };

  const confirm = async () => {
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Go" }));
  };

  const pick = async (project: string) => {
    fireEvent.click(await screen.findByRole("menuitem", { name: project }));
    await confirm();
  };

  const setLanes = async () => {
    const form = await screen.findByTestId("machine-bulk-config");
    fireEvent.change(within(form).getByLabelText("Write"), {
      target: { value: "2" },
    });
    fireEvent.click(within(form).getByTestId("machine-bulk-config-submit"));
  };

  it.each([
    ["upgradeMachine", `Upgrade ${COUNT}`, confirm],
    ["restartMachine", `Restart Bay ${COUNT}`, confirm],
    ["lendMachine", "Lend to", () => pick("Crm")],
    ["unlendMachine", "Unlend from", () => pick("Shop")],
    ["patchMachineConfig", `Lanes and memory cap ${COUNT}`, setLanes],
  ])(
    "runs %s on 7 machines from the bulk bar and reports nothing, then reports 7 single calls",
    async (action, button, finish) => {
      const { links, recorder } = await show();
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Select all rows" }),
      );
      fireEvent.click(screen.getByRole("button", { name: button }));
      await finish();

      // The bar goes once every call has settled.
      await waitFor(() => expect(screen.queryByText(/selected/)).toBeNull());
      expect(links.written).toEqual(machines.map(() => action));
      expect(recorder.of("ui.repeated-action")).toHaveLength(0);

      const api = links.client();
      for (const { id } of machines) {
        await api[action]({ params: { projectId: 7, machine: id } });
      }
      expect(recorder.of("ui.repeated-action")).toHaveLength(1);
    },
  );
});
