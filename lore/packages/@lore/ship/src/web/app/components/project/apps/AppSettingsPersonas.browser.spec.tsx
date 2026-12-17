import { DialogProvider } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  currentProjectMemberAtom,
  I18n,
} from "@lore/core/web";
import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { afterEach, describe, it } from "vitest";

import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";
import type { PersonaMode } from "../../../../../api/schemas/personaModeSchema.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import AppSettingsPersonas from "./AppSettingsPersonas.tsx";

const anInstance = (personaMode: PersonaMode): AppInstanceResource =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    projectId: 1,
    app: "acme",
    env: "staging",
    ephemeral: false,
    personaMode,
    createdAt: "2026-08-01T10:00:00.000Z",
    updatedAt: "2026-08-01T10:00:00.000Z",
  }) as never;

/**
 * Persona sign-in on a copy's Settings (#Q4868): personas are declared under
 * Plan's Requirements, so with that option off the section is gone, unless
 * the copy still carries a mode it can only turn off here.
 */
describe("AppSettingsPersonas", () => {
  const containers: Alepha[] = [];

  afterEach(async () => {
    await Promise.all(containers.splice(0).map((it) => it.stop()));
  });

  const mount = async (requirements: boolean, personaMode: PersonaMode) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(ShipI18n);
    await alepha.start();
    containers.push(alepha);

    const project = projectFixture({ options: { plan: { requirements } } });
    alepha.store.set(currentProjectAtom, project);
    alepha.store.set(currentProjectMemberAtom, {
      id: "00000000-0000-4000-8000-000000000003",
      createdAt: "2026-08-01T10:00:00.000Z",
      updatedAt: "2026-08-01T10:00:00.000Z",
      organizationId: project.organizationId,
      userId: "00000000-0000-4000-8000-000000000001",
      rank: "owner",
    });
    alepha.store.set(currentInstanceAtom, anInstance(personaMode));

    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AppSettingsPersonas />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("shows the section with Requirements on", async ({ expect }) => {
    await mount(true, "off");

    expect(screen.getByTestId("app-settings-persona-mode")).toBeTruthy();
    expect(screen.getByText("Persona sign-in")).toBeTruthy();
    expect(
      screen.queryByTestId("app-settings-personas-requirements-off"),
    ).toBeNull();
  });

  it("renders nothing with Requirements off and the copy's mode off", async ({
    expect,
  }) => {
    const view = await mount(false, "off");

    expect(screen.queryByTestId("app-settings-persona-mode")).toBeNull();
    expect(view.container.textContent).toBe("");
  });

  it("keeps the section, with a line saying why, while a copy with Requirements off still has a mode on", async ({
    expect,
  }) => {
    await mount(false, "agents");

    expect(screen.getByTestId("app-settings-persona-mode")).toBeTruthy();
    expect(
      screen.getByTestId("app-settings-personas-requirements-off").textContent,
    ).toMatch(/Requirements is off/);
    // Nothing else to turn on: Off and the mode the copy has.
    fireEvent.click(screen.getByTestId("app-settings-persona-mode"));
    const offered = (await screen.findAllByRole("option")).map(
      (it) => it.textContent,
    );
    expect(offered).toEqual(["Off", "Agents only"]);
  });
});
