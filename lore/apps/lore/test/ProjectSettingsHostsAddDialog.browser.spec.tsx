import { projectFixture } from "@lore/core/testing";
import { ProjectSettingsHostsAddDialog } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import { DeployHostConsole, DeployHostRoles } from "@lore/ship/web";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

/**
 * Answers the two controllers this dialog talks to, and records what was
 * asked. Substitution rather than `vi.mock`, per `AGENTS.md`.
 */
class RecordingLinkProvider extends LinkProvider {
  public bodies: Record<string, unknown> = {};
  public responses: Record<string, unknown> = {};

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, prop: string) => {
          const call = async (input?: { body?: unknown }) => {
            this.bodies[prop] = input?.body;
            const answer = this.responses[prop];
            if (answer instanceof Error) {
              throw answer;
            }
            return answer ?? {};
          };
          return Object.assign(call, { can: () => true });
        },
      },
    );
  }
}

// Through the fixture rather than by hand: `projectResourceSchema` gained a
// required `capabilities` with epic #36, and the atom validates against it, so
// a literal built here fails to set at all. Hosts are Core - a project with
// no capabilities still has the page - and the default set is every one of
// them, which is what this dialog would see in practice.
const aProject = projectFixture({ id: 1, title: "Alepha", slug: "alepha" });

/**
 * The page a retired host type's line links (#Q4961).
 */
class Routes {
  projectSettingsAccounts = $page({
    name: "projectSettingsAccounts",
    path: "/:projectSlug/settings/accounts",
    component: () => null,
  });
}

/**
 * The create-and-lend half of the same form.
 *
 * The fields are `HostCreateFields`'s, so what is pinned here is what only
 * this dialog owns: that the type reaches the ONE call
 * that creates and lends, and that the trust sentence names what is really
 * being granted. A Cloudflare account is not "a machine", and the sentence
 * sits above the button that grants it.
 */
describe("ProjectSettingsHostsAddDialog", () => {
  beforeAll(() => {
    // `Segmented` measures its own thumb, so the host type control needs a
    // ResizeObserver the moment these fields render (#Q2049).
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (responses: Record<string, unknown> = {}) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: RecordingLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    // Ship's host type, role and console entries (#E166).
    alepha.inject(DeployHostConsole);
    alepha.inject(DeployHostRoles);
    alepha.with(Routes);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, aProject);

    const links = alepha.inject(LinkProvider) as RecordingLinkProvider;
    links.responses = { listMyHosts: { items: [] }, ...responses };

    return {
      links,
      ...render(
        <AlephaContext.Provider value={alepha}>
          <ProjectSettingsHostsAddDialog
            open
            onOpenChange={() => {}}
            held={[]}
            onAttached={() => {}}
          />
        </AlephaContext.Provider>,
      ),
    };
  };

  it("offers no Cloudflare host any more, and points to Accounts instead (#Q4961)", async ({
    expect,
  }) => {
    const { queryByRole, findByTestId } = await show();

    const line = await findByTestId("host-create-retired");
    expect(line.textContent).toContain("Cloudflare deploys through an account");
    expect(line.querySelector("a")?.getAttribute("href")).toBe(
      "/alepha/settings/accounts",
    );
    expect(queryByRole("radio", { name: "Cloudflare" })).toBeNull();
  });

  it("keeps saying machine for a bay host", async ({ expect }) => {
    const { findByTestId, getByRole } = await show();

    fireEvent.change(await findByTestId("host-create-slug"), {
      target: { value: "ovh-1" },
    });

    const warning = await findByTestId("host-add-trust");
    expect(warning.textContent).toContain("machine");
    // Bay is the default, so no type had to be chosen to get here, which is
    // what keeps the existing e2e passing unchanged.
    // `aria-checked` on a `role="radio"` segment, where the old pair of
    // buttons carried `aria-pressed`.
    expect(
      getByRole("radio", { name: "Bay" }).getAttribute("aria-checked"),
    ).toBe("true");
  });
});
