import { DialogProvider } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  currentProjectMemberAtom,
  I18n,
} from "@lore/core/web";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import AppSigilFeatures from "./AppSigilFeatures.tsx";

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return new Proxy({}, { get: () => async () => ({}) });
  }
}

const instance = {
  id: "00000000-0000-4000-8000-000000000001",
  projectId: 1,
  app: "acme",
  env: "production",
  ephemeral: false,
  createdAt: "2026-08-01T10:00:00.000Z",
  updatedAt: "2026-08-01T10:00:00.000Z",
} as unknown as AppInstanceResource;

/**
 * The feedback button's theme select shows each theme's colour (#Q5172):
 * a swatch before every option, and the picked one's on the closed select.
 */
describe("AppSigilFeatures - the feedback button theme", () => {
  const containers: Alepha[] = [];

  afterEach(async () => {
    await Promise.all(containers.splice(0).map((it) => it.stop()));
  });

  const mount = async () => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(ShipI18n);
    await alepha.start();
    containers.push(alepha);

    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["ship"] }),
    );
    alepha.store.set(currentProjectMemberAtom, {
      id: "00000000-0000-4000-8000-000000000003",
      createdAt: "2026-08-01T10:00:00.000Z",
      updatedAt: "2026-08-01T10:00:00.000Z",
      organizationId: projectFixture().organizationId,
      userId: "00000000-0000-4000-8000-000000000001",
      rank: "owner",
    });
    alepha.store.set(currentInstanceAtom, instance);

    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AppSigilFeatures stored={undefined} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("draws a swatch of each theme's colour, and the picked one's on the trigger", async ({
    expect,
  }) => {
    await mount();

    // Closed: the default theme's swatch, on the trigger only.
    const closed = await waitFor(() => {
      const swatches = document.querySelectorAll<HTMLElement>(
        '[data-testid="sigil-theme-swatch"]',
      );
      expect(swatches).toHaveLength(1);
      return swatches[0];
    });
    expect(closed.getAttribute("data-theme")).toBe("indigo");
    expect(closed.style.backgroundColor).toBe("rgb(79, 70, 229)");
    expect(closed.closest('[data-slot="trigger-option-icon"]')).toBeTruthy();

    fireEvent.click(closed.closest("button") as HTMLElement);

    // Open: one swatch per option, each the colour of its theme; Light
    // keeps a border, so it reads on a white menu.
    const options = await screen.findAllByRole("option");
    const swatches = options.map(
      (option) =>
        option.querySelector(
          '[data-testid="sigil-theme-swatch"]',
        ) as HTMLElement,
    );
    expect(swatches.map((it) => it.getAttribute("data-theme"))).toEqual([
      "indigo",
      "red",
      "ink",
      "light",
    ]);
    expect(swatches.map((it) => it.style.backgroundColor)).toEqual([
      "rgb(79, 70, 229)",
      "rgb(220, 38, 38)",
      "rgb(24, 24, 27)",
      "rgb(255, 255, 255)",
    ]);
    expect(swatches[3].className).toContain("border");
  });
});
