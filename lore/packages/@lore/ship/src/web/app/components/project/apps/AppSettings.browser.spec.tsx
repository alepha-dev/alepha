import { DialogProvider } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  currentProjectMemberAtom,
  I18n,
  PublicUrl,
  userProjectsAtom,
} from "@lore/core/web";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { beforeAll, describe, it } from "vitest";

import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import AppSettings from "./AppSettings.tsx";

/**
 * The two routes this page navigates to. Declared here rather than booted from
 * the routers, which would pull the whole route table and every loader with it.
 */
class Routes {
  appSettings = $page({
    name: "appSettings",
    path: "/:projectSlug/apps/:app/:env/settings",
    component: () => null,
  });
  projectApps = $page({
    name: "projectApps",
    path: "/:projectSlug/apps",
    component: () => null,
  });
}

const aProject = projectFixture({ title: "Alepha", slug: "alepha" });

const anInstance = (over: Partial<AppInstanceResource> = {}) =>
  ({
    id: "00000000-0000-4000-8000-000000000010",
    projectId: 1,
    app: "acme",
    env: "production",
    ephemeral: false,
    createdAt: "2026-08-01T10:00:00.000Z",
    updatedAt: "2026-08-01T10:00:00.000Z",
    ...over,
  }) as AppInstanceResource;

class RecordingLinkProvider extends LinkProvider {
  public calls: Array<{ action: string; params?: unknown; body?: unknown }> =
    [];
  public responses: Record<string, unknown> = {};

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return new Proxy(
      {},
      {
        get:
          (_target, action: string) =>
          async (config: { params?: unknown; body?: unknown } = {}) => {
            this.calls.push({
              action,
              params: config.params,
              body: config.body,
            });
            const answer = this.responses[action];
            if (answer instanceof Error) throw answer;
            return answer ?? {};
          },
      },
    );
  }
}

/**
 * Answers the confirmation `useDialog()` opened, by clicking its action button.
 *
 * A real `<DialogProvider>` is mounted below rather than stubbed: `useDialog`
 * throws without one, and the confirmation is half of what these rows are - the
 * rename says the address moves, the delete says what goes with the row.
 *
 * Scoped to the `[role=alertdialog]` because the label collides on purpose: the
 * dialog's "Rename" is the same word as the row's own button.
 */
const confirmDialog = async () => {
  const dialog = await waitFor(() => {
    const found = document.querySelector<HTMLElement>("[role=alertdialog]");
    if (!found) throw new Error("no confirmation opened");
    return found;
  });
  const action = [...dialog.querySelectorAll("button")].at(-1)!;
  fireEvent.click(action);
};

describe("the instance Settings tab", () => {
  // Base UI measures its popup before opening one, and jsdom ships no
  // ResizeObserver. Needed since the target row became a `Control`.
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as never;
  });

  const mount = async (
    instance: AppInstanceResource,
    responses: Record<string, unknown> = {},
    {
      owner = true,
      permissions = ["project:read", "app:read"],
      project,
    }: {
      owner?: boolean;
      permissions?: string[];
      project?: ReturnType<typeof projectFixture>;
    } = {},
  ) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      // Before anything that instantiates it: a substitution after that is
      // too late.
      .with({ provide: LinkProvider, use: RecordingLinkProvider })
      .with(AlephaReact)
      .with(PublicUrl)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(ShipI18n);
    alepha.inject(Routes);
    await alepha.start();

    // ⚠️ "A plain member" is a PERMISSION SET now, not a boolean on the
    // membership row: every write control in the project UI asks
    // `useRank().can(...)`, which reads the effective set the server computed.
    alepha.store.set(
      currentProjectAtom,
      (project ??
        (owner
          ? aProject
          : projectFixture({
              title: "Alepha",
              slug: "alepha",
              permissions,
              rank: { key: "member", name: "Member" },
            }))) as never,
    );
    alepha.store.set(currentProjectMemberAtom, {
      id: "00000000-0000-4000-8000-000000000003",
      createdAt: "2026-08-26T10:00:00.000Z",
      updatedAt: "2026-08-26T10:00:00.000Z",
      userId: "00000000-0000-4000-8000-000000000001",
      organizationId: aProject.organizationId,
      rank: owner ? "owner" : "member",
    } as never);
    alepha.store.set(currentInstanceAtom, instance as never);
    alepha.store.set(currentInstancesAtom, [instance] as never);

    const links = alepha.inject(LinkProvider) as RecordingLinkProvider;
    links.responses = responses;

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AppSettings />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    return { alepha, links, router: alepha.inject(ReactRouter), view };
  };

  it("renames one half and sends only that key", async ({ expect }) => {
    // Each row PATCHes its own field, which is what lets five of them share one
    // instance without writing a stale copy of another's draft.
    const { links, view } = await mount(anInstance(), {
      updateApp: anInstance({ env: "staging" }),
    });

    const field =
      view.container.querySelector<HTMLInputElement>("#app-settings-env")!;
    fireEvent.change(field, { target: { value: "staging" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await confirmDialog();

    // The target section reads its own lists on mount, so this filters rather
    // than counting: what matters is the ONE write and its shape.
    const writes = () => links.calls.filter((it) => it.action === "updateApp");
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({
      action: "updateApp",
      params: { projectId: 1, app: "acme", env: "production" },
      body: { env: "staging" },
    });
  });

  it("writes both atoms and moves the address bar", async ({ expect }) => {
    // The redirect resolves the new segments against the list, so a list that
    // does not have them yet sends the reader to a page that 404s.
    const { alepha, router, view } = await mount(anInstance(), {
      updateApp: anInstance({ env: "staging" }),
    });

    const field =
      view.container.querySelector<HTMLInputElement>("#app-settings-env")!;
    fireEvent.change(field, { target: { value: "staging" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await confirmDialog();

    await waitFor(() =>
      expect(alepha.store.get(currentInstanceAtom)?.env).toBe("staging"),
    );
    expect(
      (alepha.store.get(currentInstancesAtom) ?? []).map((it) => it.env),
    ).toEqual(["staging"]);
    await waitFor(() =>
      expect(router.state.url.pathname).toBe(
        "/alepha/apps/acme/staging/settings",
      ),
    );
  });

  it("clears the pinned address with an empty field", async ({ expect }) => {
    // The empty field is the way back to the detected host; with omission as
    // the only "no", a wrong pin could never be taken off.
    const { links, view } = await mount(
      anInstance({ url: "https://wrong.example" }),
      {
        updateApp: anInstance(),
      },
    );

    const field =
      view.container.querySelector<HTMLInputElement>("#app-settings-url")!;
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.keyDown(field, { key: "Enter" });

    // Read on every attempt, not once: the save is a `useAction` run, which
    // reaches the client a tick after the keypress (#E59, #Q2329), so a copy
    // taken synchronously would never see the write.
    const writes = () => links.calls.filter((it) => it.action === "updateApp");
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ url: "" });
  });

  it("sets a machine copy's domains as a list, and shows no Domains row elsewhere (#Q3796)", async ({
    expect,
  }) => {
    const bay = anInstance({
      machineId: "00000000-0000-4000-8000-0000000000b1",
      machine: { id: "00000000-0000-4000-8000-0000000000b1", slug: "ovh" },
    });
    const { links, view } = await mount(bay, {
      updateApp: { ...bay, domains: ["app.example.com", "www.example.com"] },
    });

    const field = view.container.querySelector<HTMLInputElement>(
      "#app-settings-domains",
    )!;
    fireEvent.change(field, {
      target: { value: "app.example.com, www.example.com" },
    });
    fireEvent.keyDown(field, { key: "Enter" });

    const writes = () => links.calls.filter((it) => it.action === "updateApp");
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({
      domains: ["app.example.com", "www.example.com"],
    });

    view.unmount();
    const other = await mount(anInstance());
    expect(
      other.view.container.querySelector("#app-settings-domains"),
    ).toBeNull();
  });

  it("offers only the machines the project was lent", async ({ expect }) => {
    // No `view`: the trigger is found by role on `screen`, and the popup it
    // opens is portalled to the body rather than into the container.
    await mount(anInstance(), {
      listMachines: {
        items: [
          {
            id: "00000000-0000-4000-8000-0000000000e1",
            slug: "ovh-1",
            online: true,
          },
        ],
      },
    });

    // ⚠️ By ROLE and accessible name, not by `[data-slot=select-trigger]`.
    // The row moved from the raw `Select` onto `Control` (feedback #P2121),
    // which renders a Base UI combobox trigger and carries no such slot - and
    // a query naming an implementation detail of the primitive is exactly
    // what a migration to another one has to break.
    const trigger = await waitFor(() =>
      screen.getByRole("combobox", { name: "Deploys to" }),
    );
    fireEvent.keyDown(trigger, { key: "ArrowDown" });

    await waitFor(() => expect(document.body.textContent).toContain("ovh-1"));
    // The clear row is there too: pointing nowhere is a real state.
    expect(screen.getByRole("option", { name: "None" })).toBeTruthy();
  });

  /**
   * Each section follows the Ship option it belongs to (#Q3632): the
   * credential is a sigil, which only Track collects with, and the target is
   * where a Deploy goes.
   */
  it("hides Credential with Track off and Host with Deploy off", async ({
    expect,
  }) => {
    const shipWith = (options: Record<string, boolean>) =>
      projectFixture({
        title: "Alepha",
        slug: "alepha",
        options: { ship: options },
      });

    const trackOff = await mount(
      anInstance(),
      {},
      {
        project: shipWith({ track: false, deploy: true }),
      },
    );
    await waitFor(() =>
      expect(trackOff.view.container.querySelector("#host")).not.toBeNull(),
    );
    expect(trackOff.view.container.querySelector("#sigil")).toBeNull();
    trackOff.view.unmount();

    const deployOff = await mount(
      anInstance(),
      {},
      {
        project: shipWith({ track: true, deploy: false }),
      },
    );
    await waitFor(() =>
      expect(deployOff.view.container.querySelector("#sigil")).not.toBeNull(),
    );
    expect(deployOff.view.container.querySelector("#host")).toBeNull();
  });

  it("says so and links out when nothing is lent", async ({ expect }) => {
    // An empty select would be a control that changes nothing, which is the
    // failure folio #1172 records.
    const { view } = await mount(anInstance(), {
      listMachines: { items: [] },
      listAccounts: { items: [] },
    });

    await waitFor(() =>
      expect(view.container.textContent).toContain("No machine is lent"),
    );
    expect(
      view.container.querySelector<HTMLAnchorElement>(
        'a[href="/alepha/settings/machines"]',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Deploys to" })).toBeNull();
  });

  it("hides every mutation from a member", async ({ expect }) => {
    // Refused server-side without `app:manage`, and the controls are disabled
    // here purely so a member is not walked through a destructive confirmation
    // only to be refused at the end.
    const { view } = await mount(anInstance(), {}, { owner: false });

    for (const id of [
      "#app-settings-app",
      "#app-settings-env",
      "#app-settings-url",
    ]) {
      expect(view.container.querySelector<HTMLInputElement>(id)?.disabled).toBe(
        true,
      );
    }
    expect(
      view.container
        .querySelector<HTMLButtonElement>('button[aria-label="Delete"]')
        ?.hasAttribute("disabled"),
    ).toBe(true);
  });

  it("opens the same controls to a rank holding app:manage, owner or not", async ({
    expect,
  }) => {
    const { view } = await mount(
      anInstance(),
      {},
      {
        owner: false,
        permissions: ["project:read", "app:read", "app:manage"],
      },
    );

    for (const id of [
      "#app-settings-app",
      "#app-settings-env",
      "#app-settings-url",
    ]) {
      expect(view.container.querySelector<HTMLInputElement>(id)?.disabled).toBe(
        false,
      );
    }
    expect(
      view.container
        .querySelector<HTMLButtonElement>('button[aria-label="Delete"]')
        ?.hasAttribute("disabled"),
    ).toBe(false);
  });

  it("moves the app to the project picked, and leaves for it (#Q6238)", async ({
    expect,
  }) => {
    const { alepha, links, router, view } = await mount(anInstance(), {
      moveApp: { app: "acme", envs: ["production"] },
    });
    alepha.store.set(userProjectsAtom, {
      projects: [
        aProject,
        projectFixture({ id: 2, title: "Storefront", slug: "storefront" }),
      ].map((it) => ({
        ...it,
        areaCount: 0,
        openQuestCount: 0,
        owner: true,
        lastActivityAt: "2026-01-01T00:00:00.000Z",
      })),
      totalCount: 2,
      ownedCount: 2,
      maxProjects: 50,
      canCreate: true,
    } as never);

    fireEvent.click(view.getByTestId("app-move"));
    const submit = await screen.findByTestId("app-move-submit");
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId("app-move-project"));
    // The project the app is in is not offered.
    const options = await screen.findAllByRole("option");
    expect(options.map((it) => it.textContent)).toEqual(["Storefront"]);
    fireEvent.click(options[0]!);
    await waitFor(() =>
      expect((submit as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(submit);

    await waitFor(() =>
      expect(links.calls.filter((it) => it.action === "moveApp")).toEqual([
        {
          action: "moveApp",
          params: { projectId: 1, app: "acme" },
          body: { projectId: 2 },
        },
      ]),
    );
    await waitFor(() =>
      expect(router.state.url.pathname).toBe("/storefront/apps"),
    );
  });

  it("offers a plain member no move", async ({ expect }) => {
    const { view } = await mount(anInstance(), {}, { owner: false });
    expect((view.getByTestId("app-move") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
