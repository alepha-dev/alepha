import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { ProjectSettingsCapabilitiesPage } from "@lore/core/testing";
import {
  CapabilityRowRegistry,
  currentProjectAtom,
  I18n,
} from "@lore/core/web";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import type { ReactNode } from "react";
import { describe, it } from "vitest";

import { ShipI18n } from "../../../services/ShipI18n.ts";
import { DeployShell } from "../../../shell/DeployShell.ts";

interface SetCapabilityCall {
  params: { projectId: number; key: string };
  body: { enabled: boolean; options?: Record<string, boolean> };
}

// Apps OFF: the page's switch is what turns it on, and a fixture that
// already had it would assert nothing. A row exists only for an enabled
// capability, so "off" is the absence of one.
const aProject = projectFixture({
  capabilities: ["plan", "remember"],
});

/**
 * Stands in for the HTTP-backed client that `useProjectFeatureToggle` writes
 * through (`AGENTS.md`: never `vi.mock`).
 */
class FakeLinkProvider extends LinkProvider {
  calls: SetCapabilityCall[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    const setCapability: any = async (config: SetCapabilityCall) => {
      this.calls.push(config);
      return {
        ...aProject,
        capabilities: config.body.enabled
          ? [
              {
                key: config.params.key,
                enabledAt: "2026-09-06T10:00:00.000Z",
                options: config.body.options ?? {},
              },
            ]
          : [],
      };
    };
    // ⚠️ Every virtual action carries `can()`, and the capability switch reads
    // it since epic #E39: a rank without `capability:manage` cannot move it. The
    // wrapper answers for the ones this page reads and this fake does not
    // stub - the ignore-rules dialog's own two, for instance.
    return virtualClientFake({ setCapability });
  }
}

/**
 * Ship's switches, on General > Capabilities since #Q2565. Ship's own
 * Features tab is gone (#Q4059): its last settings, the coverage target and
 * alert, are General > Quality, Build's.
 *
 * The case that matters is still the KEY, and it survived the move: the label
 * says "Apps" and the persisted key is `apps`. What changed is that the key
 * can now be the honest one, because it lives in a row of its own rather than
 * inside `projects.features` - where `sigils` had to keep its name forever,
 * for the same reason `milestones` does.
 */
describe("the Ship capability switches", () => {
  const mount = async (ui: ReactNode = <ProjectSettingsCapabilitiesPage />) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      // Before the modules that reach for it - a substitution after
      // `LinkProvider` has been instantiated is a `TooLateSubstitutionError`.
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      // The catalogue itself. Without it `tr()` echoes the key, so the copy
      // assertion below would pass against the key name and prove nothing.
      .with(I18n)
      .with(ShipI18n)
      .with(CapabilityRowRegistry)
      .with(DeployShell);
    await alepha.start();
    alepha.store.set(currentProjectAtom, aProject);

    const view = render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );

    return { alepha, fake: alepha.inject(FakeLinkProvider), view };
  };

  it("turns the Ship capability on, whatever the label says", async ({
    expect,
  }) => {
    const { alepha, fake, view } = await mount();

    fireEvent.click(await view.findByRole("switch", { name: "Ship" }));

    // ⚠️ `track` rides along, and only because this is the FIRST enable.
    // There is no row to carry options from, and sending `{}` would give Apps
    // with nothing tracked - not what the wizard makes, and a dead end the
    // reader has to discover. On a capability that already has a row the
    // stored options are sent unchanged instead.
    await waitFor(() =>
      expect(fake.calls).toEqual([
        {
          params: { projectId: 1, key: "ship" },
          body: {
            enabled: true,
            options: {
              track: true,
              deploy: false,
              uptime: false,
              stacks: false,
            },
          },
        },
      ]),
    );
    await waitFor(() =>
      expect(
        alepha.store
          .get(currentProjectAtom)
          ?.capabilities.some((it) => it.key === "ship"),
      ).toBe(true),
    );
  });

  it("lists Monitor apps beside Track apps and Deploy apps in General only (#Q3702)", async ({
    expect,
  }) => {
    // Monitoring only (#Q3597): Track and Deploy off, Monitor on. General
    // lists all three.
    const { alepha, view } = await mount();
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        capabilities: ["ship"],
        options: { ship: { track: false, deploy: false, uptime: true } },
      }),
    );

    const monitor = await view.findByRole("switch", { name: "Monitor apps" });
    expect(monitor.getAttribute("aria-checked")).toBe("true");
    expect(
      view
        .getByRole("switch", { name: "Track apps" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      view
        .getByRole("switch", { name: "Deploy apps" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(view.container.textContent).not.toContain("Healthchecks");
  });

  it("explains the switch from the catalogue, not from its key", async ({
    expect,
  }) => {
    const { view } = await mount();

    // The dictionaries are `lazy`, one dynamic import per locale, so the first
    // paint carries keys rather than copy. The description comes from the
    // capability's own declaration now, not from a hand-maintained `Record`
    // keyed by feature name.
    await waitFor(() =>
      expect(view.container.textContent).toMatch(
        /apps and their deploys, analytics, errors, vitals/i,
      ),
    );

    expect(view.container.textContent).not.toContain(
      "project.capability.ship.description",
    );
    // The copy this page carried while its key said `sigils` and every label
    // said Apps. Every clause of it was stale: a sigil is optional now, and it
    // belongs to one deployed copy rather than to an app.
    expect(view.container.textContent).not.toContain("one token per app");
  });
});
