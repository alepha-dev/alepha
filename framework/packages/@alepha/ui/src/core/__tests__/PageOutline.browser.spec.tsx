import { render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { expectAccessible } from "alepha/testing/react";
import { renderToString } from "react-dom/server";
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

  it("draws the rail in the server render from the entries it is given", () => {
    const page = (entries?: { id: string; label: string; level?: number }[]) =>
      renderToString(
        <PageOutline entries={entries}>
          <div id="a" {...outlineEntry("A")} />
          <div id="b" {...outlineEntry("B", { level: 2 })} />
        </PageOutline>,
      );

    // Read from the DOM, the rail only exists once mounted: the server
    // render has none, and the content narrows when it appears.
    expect(page()).not.toContain("<nav");

    const html = page([
      { id: "a", label: "A" },
      { id: "b", label: "B", level: 2 },
    ]);
    expect(html).toContain('aria-label="On this page"');
    expect(html).toContain('href="#a"');
    expect(html).toContain('href="#b"');
    // Written before the content (and drawn after it), so a browser painting
    // the page as it parses has the rail before it has the content.
    expect(html.indexOf("<nav")).toBeLessThan(html.indexOf('id="a"'));
  });

  it("lets the DOM correct entries given for the first render", async () => {
    render(
      <PageOutline
        entries={[
          { id: "a", label: "Stale" },
          { id: "gone", label: "Gone" },
        ]}
      >
        <div id="a" {...outlineEntry("A")} />
        <div id="b" {...outlineEntry("B")} />
      </PageOutline>,
    );

    await waitFor(() =>
      expect(screen.getByRole("link", { name: "B" })).toBeTruthy(),
    );
    expect(screen.getByRole("link", { name: "A" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Gone" })).toBeNull();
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
