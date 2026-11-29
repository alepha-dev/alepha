import { render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { expectAccessible } from "alepha/testing/react";
import { afterEach, describe, expect, it } from "vitest";

import { SettingsDangerSection } from "../../settings/SettingsDangerSection.tsx";
import { SettingsRow } from "../../settings/SettingsRow.tsx";
import { SettingsSection } from "../../settings/SettingsSection.tsx";
import { outlineEntry, PageOutline } from "../PageOutline.tsx";

describe("PageOutline", () => {
  afterEach(() => {
    history.replaceState(null, "", window.location.pathname);
  });

  it("lists every section with an id, labelled by its title", async () => {
    // The danger section's default title is a catalogue entry: it renders
    // inside an app.
    const alepha = Alepha.create().with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <PageOutline>
          <SettingsSection id="general" title="General">
            <SettingsRow label="Name" />
          </SettingsSection>
          <SettingsSection title="Untargeted">
            <SettingsRow label="Hidden" />
          </SettingsSection>
          <div id="features" {...outlineEntry("Features")} />
          <SettingsDangerSection id="danger">
            <SettingsRow label="Delete" />
          </SettingsDangerSection>
        </PageOutline>
      </AlephaContext.Provider>,
    );

    const nav = await screen.findByRole("navigation", { name: "On this page" });
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["General", "#general"],
      ["Features", "#features"],
      ["Danger zone", "#danger"],
    ]);
    await expectAccessible();
    await alepha.stop();
  });

  it("indents a nested entry under the one above it", async () => {
    render(
      <PageOutline>
        <div id="setup" {...outlineEntry("Setup")} />
        <div id="install" {...outlineEntry("Install", { level: 2 })} />
        <div id="deploy" {...outlineEntry("Deploy", { level: 1 })} />
      </PageOutline>,
    );

    const setup = await screen.findByRole("link", { name: "Setup" });
    const install = screen.getByRole("link", { name: "Install" });
    const deploy = screen.getByRole("link", { name: "Deploy" });
    expect(setup.className).toContain("pl-3");
    expect(install.className).toContain("pl-6");
    expect(deploy.className).toContain("pl-3");
    expect(
      document.getElementById("deploy")?.hasAttribute("data-outline-level"),
    ).toBe(false);
  });

  it("draws no rail for a single entry", () => {
    render(
      <PageOutline>
        <SettingsSection id="only" title="Only">
          <SettingsRow label="Name" />
        </SettingsSection>
      </PageOutline>,
    );

    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("picks up a section that renders after mount", async () => {
    const { rerender } = render(
      <PageOutline>
        <div id="a" {...outlineEntry("A")} />
      </PageOutline>,
    );
    expect(screen.queryByRole("navigation")).toBeNull();

    rerender(
      <PageOutline>
        <div id="a" {...outlineEntry("A")} />
        <div id="b" {...outlineEntry("B")} />
      </PageOutline>,
    );

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "B" })).toBeTruthy(),
    );
  });

  it("puts the entry in the hash on click and marks it current", async () => {
    render(
      <PageOutline>
        <div id="a" {...outlineEntry("A")} />
        <div id="b" {...outlineEntry("B")} />
      </PageOutline>,
    );

    const link = await screen.findByRole("link", { name: "B" });
    link.click();

    expect(window.location.hash).toBe("#b");
    await waitFor(() =>
      expect(link.getAttribute("aria-current")).toBe("location"),
    );
  });

  it("renders when opened on a hash that is not valid percent-encoding", async () => {
    history.replaceState(null, "", `${window.location.pathname}#100%`);
    render(
      <PageOutline>
        <div id="a" {...outlineEntry("A")} />
        <div id="b" {...outlineEntry("B")} />
      </PageOutline>,
    );

    expect(
      await screen.findByRole("navigation", { name: "On this page" }),
    ).toBeTruthy();
  });
});
