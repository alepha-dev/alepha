import { render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { describe, it } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { I18n } from "../../../services/I18n.ts";
import ProjectSettingsQualityPage from "./ProjectSettingsQualityPage.tsx";

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      getProjectThresholds: async () => ({ coverageMin: 70 }),
    });
  }
}

/**
 * General > Reports (#Q4059, #Q5613): groups the coverage target and the
 * coverage alert inside a single labelled Quality `SettingsSection`.
 */
describe("ProjectSettingsQualityPage", () => {
  it("groups the coverage target and the coverage alert under a labelled Quality SettingsSection", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["reports"] }),
    );

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <ProjectSettingsQualityPage />
      </AlephaContext.Provider>,
    );

    expect(await view.findByText("Quality")).toBeTruthy();
    expect(
      view.getByText(
        "Coverage target drawn on Quality reports and the threshold that triggers alerts.",
      ),
    ).toBeTruthy();
    expect(await view.findByText("Coverage target (%)")).toBeTruthy();
    expect(await view.findByText("Coverage alert threshold (%)")).toBeTruthy();
    const section = view.container.querySelector("#quality");
    expect(section).toBeTruthy();
    expect(section?.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    await alepha.stop();
  });
});
