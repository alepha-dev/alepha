import { DialogProvider } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import { ProjectSettingsHostsPage } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import { DeployHostConsole, DeployHostRoles } from "@lore/ship/web";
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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

const HOME_ID = "00000000-0000-4000-8000-0000000000a1";
const BORROWED_ID = "00000000-0000-4000-8000-0000000000b1";
const UNLENT_ID = "00000000-0000-4000-8000-0000000000c1";
const ME = "00000000-0000-4000-8000-0000000000e1";

const lent = (id: string, slug: string, isHome: boolean) => ({
  id,
  slug,
  type: "bay",
  online: true,
  overdue: false,
  deployAllowed: true,
  acceptedRuntimes: ["node"],
  home: isHome ? { id: 7, title: "Acme" } : { id: 8, title: "Infra" },
  isHome,
  can: isHome ? ["host:read"] : [],
  lentAt: "2026-09-01T10:00:00.000Z",
});

const homed = (id: string, slug: string) => ({
  id,
  slug,
  type: "bay",
  online: false,
  overdue: false,
  deployAllowed: false,
  collectSeries: false,
  statsIntervalSeconds: 1800,
  acceptedRuntimes: ["node"],
  createdAt: "2026-09-01T10:00:00.000Z",
  updatedAt: "2026-09-01T10:00:00.000Z",
  project: { id: 7, title: "Acme" },
  can: ["host:read"],
  projects: [],
});

class HostLinks extends LinkProvider {
  /**
   * More home hosts, after the two every test has.
   */
  extraHome: object[] = [];
  /**
   * Lent hosts that are Agent hosts (#Q4065).
   */
  agents: string[] = [];
  /**
   * The project's default Agent host (#Q4636), and the hosts made the
   * default since (#Q4637).
   */
  defaultAgent?: string;
  madeDefault: string[] = [];
  /**
   * The project's default deploy host (#Q4698), and the calls that set or
   * cleared it.
   */
  defaultDeploy?: string;
  deployCalls: string[] = [];
  /**
   * The viewer's subscription rows, read and written by the toolbar's bell
   * (#Q4791).
   */
  subscriptions: Array<{ id: string; event: string }> = [];
  /**
   * The hosts deleted from the row menu (#Q4792), gone from every read.
   */
  deleted: string[] = [];

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, action: string) =>
          Object.assign(
            async (request: { params: { hostId: string } }) => {
              if (action === "listProjectHosts") {
                return {
                  items: [
                    lent(HOME_ID, "ovh-home", true),
                    lent(BORROWED_ID, "ovh-infra", false),
                  ]
                    .map((host) =>
                      this.defaultDeploy === host.id
                        ? { ...host, defaultDeployHost: true }
                        : host,
                    )
                    .map((host) =>
                      this.agents.includes(host.id)
                        ? {
                            ...host,
                            agentHost: true,
                            ...(this.defaultAgent === host.id
                              ? { defaultAgentHost: true }
                              : {}),
                          }
                        : host,
                    ),
                };
              }
              if (action === "setDefaultAgentHost") {
                this.madeDefault.push(request.params.hostId);
                this.defaultAgent = request.params.hostId;
                return { ok: true };
              }
              if (action === "setDefaultDeployHost") {
                this.deployCalls.push(`set ${request.params.hostId}`);
                this.defaultDeploy = request.params.hostId;
                return { ok: true };
              }
              if (action === "clearDefaultDeployHost") {
                this.deployCalls.push(`clear ${request.params.hostId}`);
                if (this.defaultDeploy === request.params.hostId) {
                  this.defaultDeploy = undefined;
                }
                return { ok: true };
              }
              if (action === "listSubscriptions") {
                return { items: this.subscriptions };
              }
              if (action === "deleteSubscription") {
                const { id } = request.params as unknown as { id: string };
                this.subscriptions = this.subscriptions.filter(
                  (it) => it.id !== id,
                );
                return { ok: true };
              }
              if (action === "getProjectEventCatalog") return { items: [] };
              if (action === "deleteHost") {
                this.deleted.push(request.params.hostId);
                return { ok: true };
              }
              if (action === "listHomeHosts") {
                return {
                  items: [
                    homed(HOME_ID, "ovh-home"),
                    homed(UNLENT_ID, "spare"),
                    ...this.extraHome,
                  ].filter(
                    (host) =>
                      !this.deleted.includes((host as { id: string }).id),
                  ),
                };
              }
              return {};
            },
            { can: () => true },
          ),
      },
    );
  }
}

class Routes {
  bay = $page({
    name: "bay",
    path: "/:projectSlug/hosts/:hostSlug",
    component: () => null,
  });
}

/**
 * The project's Hosts tab (#Q3281), one table since #Q3409: the hosts
 * this project is the home of and the ones it borrows share it, told apart by
 * the Origin column, and a home host never reads as lent.
 */
describe("ProjectSettingsHostsPage", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("separates the hosts the project is the home of from those it borrows", async ({
    expect,
  }) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: HostLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    // Ship's host type, role and console entries (#E166).
    alepha.inject(DeployHostConsole);
    alepha.inject(DeployHostRoles);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsHostsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("home-host-row")).toHaveLength(2),
    );
    // One table, three rows: two home hosts, one borrowed.
    const rows = [...document.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(3);
    const text = (slug: string) =>
      rows.find((row) => row.textContent?.includes(slug))?.textContent ?? "";

    // A home host is "This project", lent to its home or not.
    expect(text("ovh-home")).toContain("This project");
    expect(text("ovh-home")).not.toContain("Lent");
    // Only the one its home does not lend to itself says so, since the
    // project cannot deploy onto it.
    expect(text("spare")).toContain("Not lent to this project");
    expect(text("ovh-home")).not.toContain("Not lent to this project");
    // The borrowed one is flagged Lent and names its home project.
    expect(screen.getAllByTestId("host-row")).toHaveLength(1);
    expect(text("ovh-infra")).toContain("Lent");
    expect(text("ovh-infra")).toContain("lent by Infra");

    // Add a host is the table's toolbar action, and Origin a filter.
    expect(screen.getByRole("button", { name: "Add a host" })).toBeTruthy();
    expect(screen.getAllByText("Origin").length).toBeGreaterThan(0);
  });

  it("reads N/A for a cloudflare host's Last seen, never connected for a bay one (#Q3943)", async ({
    expect,
  }) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: HostLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    // Ship's host type, role and console entries (#E166).
    alepha.inject(DeployHostConsole);
    alepha.inject(DeployHostRoles);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    (alepha.inject(LinkProvider) as HostLinks).extraHome = [
      {
        ...homed("00000000-0000-4000-8000-0000000000c9", "cf"),
        type: "cloudflare",
        credentialStatus: "valid",
      },
    ];
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsHostsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("home-host-row")).toHaveLength(3),
    );
    const lastSeen = (slug: string) =>
      [...document.querySelectorAll("tbody tr")]
        .find((row) => row.textContent?.includes(slug))
        ?.querySelector('[data-testid="host-last-seen"]')?.textContent;
    expect(lastSeen("cf")).toBe("N/A");
    expect(lastSeen("spare")).toBe("never connected");
  });

  it("marks Agent hosts in Capabilities, none of them a default, with no card above the table (#Q4065, #Q4223)", async ({
    expect,
  }) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: HostLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    // Ship's host type, role and console entries (#E166).
    alepha.inject(DeployHostConsole);
    alepha.inject(DeployHostRoles);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    (alepha.inject(LinkProvider) as HostLinks).agents = [HOME_ID, BORROWED_ID];
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    });
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsHostsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("host-agent")).toHaveLength(2),
    );
    const pill = (slug: string) =>
      [...document.querySelectorAll("tbody tr")]
        .find((row) => row.textContent?.includes(slug))
        ?.querySelector('[data-testid="host-agent"]');
    expect(pill("ovh-infra")?.textContent).toBe("agent");
    expect(pill("ovh-infra")?.getAttribute("data-default")).not.toBe("true");
    expect(pill("ovh-home")?.textContent).toBe("agent");
    expect(pill("spare")).toBeFalsy();
    expect(screen.queryByTestId("project-agent-host")).toBeNull();
    expect(screen.queryByText("Default Agent host")).toBeNull();
  });

  it("badges the project's default Agent host, and Set as default makes another one the default (#Q4637)", async ({
    expect,
  }) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: HostLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(DeployHostConsole);
    alepha.inject(DeployHostRoles);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const links = alepha.inject(LinkProvider) as HostLinks;
    links.agents = [HOME_ID, BORROWED_ID];
    links.defaultAgent = HOME_ID;
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsHostsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const rowOf = (slug: string) =>
      [...document.querySelectorAll("tbody tr")].find((row) =>
        row.textContent?.includes(slug),
      ) as HTMLElement;
    await waitFor(() =>
      expect(screen.getAllByTestId("host-default-agent")).toHaveLength(1),
    );
    expect(
      within(rowOf("ovh-home")).queryByTestId("host-default-agent"),
    ).toBeTruthy();

    fireEvent.click(
      within(rowOf("ovh-infra")).getByRole("button", {
        name: "Open row actions",
      }),
    );
    const setDefault = await waitFor(() => {
      const found = [...document.querySelectorAll('[role="menuitem"]')].find(
        (item) => item.textContent === "Set as default",
      );
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    fireEvent.click(setDefault);
    await waitFor(() => expect(links.madeDefault).toEqual([BORROWED_ID]));
    // Read again: the badge moves to the new default.
    await waitFor(() =>
      expect(
        within(rowOf("ovh-infra")).queryByTestId("host-default-agent"),
      ).toBeTruthy(),
    );
    expect(
      within(rowOf("ovh-home")).queryByTestId("host-default-agent"),
    ).toBeNull();
  });

  it("makes a lent host the default for deploys, badges it, and unsets it (#Q4698)", async ({
    expect,
  }) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: HostLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(DeployHostConsole);
    alepha.inject(DeployHostRoles);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const links = alepha.inject(LinkProvider) as HostLinks;
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsHostsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const rowOf = (slug: string) =>
      [...document.querySelectorAll("tbody tr")].find((row) =>
        row.textContent?.includes(slug),
      ) as HTMLElement;
    const choose = async (slug: string, label: string) => {
      fireEvent.click(
        within(rowOf(slug)).getByRole("button", { name: "Open row actions" }),
      );
      const item = await waitFor(() => {
        const found = [...document.querySelectorAll('[role="menuitem"]')].find(
          (it) => it.textContent === label,
        );
        expect(found).toBeTruthy();
        return found as HTMLElement;
      });
      fireEvent.click(item);
    };
    await waitFor(() => expect(rowOf("ovh-infra")).toBeTruthy());
    expect(screen.queryByTestId("host-default-deploy")).toBeNull();

    await choose("ovh-infra", "Set as default for deploys");
    await waitFor(() =>
      expect(
        within(rowOf("ovh-infra")).queryByTestId("host-default-deploy"),
      ).toBeTruthy(),
    );
    expect(screen.getAllByTestId("host-default-deploy")).toHaveLength(1);

    await choose("ovh-infra", "Unset as default for deploys");
    await waitFor(() =>
      expect(screen.queryByTestId("host-default-deploy")).toBeNull(),
    );
    expect(links.deployCalls).toEqual([
      `set ${BORROWED_ID}`,
      `clear ${BORROWED_ID}`,
    ]);
  });

  it("turns the hosts bell off when every event is unchecked: the button reads Turn off, and the viewer's host rows go (#Q4791)", async ({
    expect,
  }) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: HostLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(DeployHostConsole);
    alepha.inject(DeployHostRoles);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const links = alepha.inject(LinkProvider) as HostLinks;
    links.subscriptions = [
      "host.credential_invalid",
      "host.expired",
      "host.offline",
      "host.online",
    ].map((event, i) => ({
      id: `row-${i}`,
      projectId: 7,
      event,
      memberId: ME,
      channels: ["inapp"],
      createdAt: "2026-12-01T00:00:00.000Z",
    }));
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    alepha.store.set(currentUserAtom, { id: ME, roles: ["user"] } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsHostsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const bell = await screen.findByTestId("hosts-subscription-bell");
    await waitFor(() => expect(bell.getAttribute("aria-pressed")).toBe("true"));
    fireEvent.click(bell);
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByTestId("subscription-bell-confirm");
    expect(confirm.textContent).toBe("Save");

    const boxes = within(dialog).getAllByRole("checkbox");
    expect(boxes).toHaveLength(4);
    for (const box of boxes) fireEvent.click(box);
    await waitFor(() => expect(confirm.textContent).toBe("Turn off"));
    expect(confirm.hasAttribute("disabled")).toBe(false);

    fireEvent.click(confirm);
    await waitFor(() => expect(links.subscriptions).toHaveLength(0));
    await waitFor(() =>
      expect(
        screen
          .getByTestId("hosts-subscription-bell")
          .getAttribute("aria-pressed"),
      ).toBe("false"),
    );
  });

  it("deletes a home host from its row menu, behind the provisioned-server confirmation, and only where host:delete allows (#Q4792)", async ({
    expect,
  }) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: HostLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(DeployHostConsole);
    alepha.inject(DeployHostRoles);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const links = alepha.inject(LinkProvider) as HostLinks;
    const DOOMED_ID = "00000000-0000-4000-8000-0000000000d1";
    links.extraHome = [
      {
        ...homed(DOOMED_ID, "doomed"),
        can: ["host:read", "host:delete"],
        provider: "hetzner",
        providerServerId: "srv-42",
      },
    ];
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsHostsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const rowOf = (slug: string) =>
      [...document.querySelectorAll("tbody tr")].find((row) =>
        row.textContent?.includes(slug),
      ) as HTMLElement | undefined;
    const menuOf = async (slug: string) => {
      fireEvent.click(
        within(rowOf(slug) as HTMLElement).getByRole("button", {
          name: "Open row actions",
        }),
      );
      return waitFor(() => {
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        expect(items.length).toBeGreaterThan(0);
        return items;
      });
    };
    const labels = (items: Element[]) => items.map((it) => it.textContent);
    await waitFor(() => expect(rowOf("doomed")).toBeTruthy());

    // A lent host keeps Detach only: it is deleted from its home.
    const lentMenu = await menuOf("ovh-infra");
    expect(labels(lentMenu)).toContain("Detach");
    expect(labels(lentMenu)).not.toContain("Delete host");
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0),
    );

    // A home host the viewer may not delete offers no Delete host.
    const homeMenu = await menuOf("ovh-home");
    expect(labels(homeMenu)).not.toContain("Delete host");
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0),
    );

    const doomedMenu = await menuOf("doomed");
    fireEvent.click(
      doomedMenu.find((it) => it.textContent === "Delete host") as Element,
    );
    // The console's confirmation, provisioned wording included (#Q3167).
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("srv-42");
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(links.deleted).toEqual([DOOMED_ID]));
    await waitFor(() => expect(rowOf("doomed")).toBeUndefined());
    expect(rowOf("ovh-home")).toBeTruthy();
  });
});
