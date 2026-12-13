import { render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { afterEach, describe, it } from "vitest";

import { legalPagesAtom } from "../../atoms/legalPagesAtom.ts";
import { I18n } from "../../services/I18n.ts";
import LegalConsent from "./LegalConsent.tsx";
import LegalFooter from "./LegalFooter.tsx";

/**
 * The three routes the links point to, under the names the real router
 * gives them.
 */
class Routes {
  legalNotice = $page({
    name: "legalNotice",
    path: "/legal",
    component: () => null,
  });
  legalPrivacy = $page({
    name: "legalPrivacy",
    path: "/privacy",
    component: () => null,
  });
  legalTerms = $page({
    name: "legalTerms",
    path: "/terms",
    component: () => null,
  });
}

type Published = { notice?: boolean; privacy?: boolean; terms?: boolean };

/**
 * The links to the instance's legal pages and the sign-up line (#Q5022):
 * nothing at all while the admin wrote no page, and only the pages written
 * once they have.
 */
describe("legal links", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    node: React.ReactNode,
    published: Published,
    lang: "en" | "fr" = "en",
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    alepha.store.set(legalPagesAtom, {
      loaded: true,
      notice: false,
      privacy: false,
      terms: false,
      ...published,
    });

    return render(
      <AlephaContext.Provider value={alepha}>{node}</AlephaContext.Provider>,
    );
  };

  const links = (container: HTMLElement) =>
    [...container.querySelectorAll("a")].map((a) => [
      a.textContent,
      a.getAttribute("href"),
    ]);

  it("leaves the footer an empty band while no page is written", async ({
    expect,
  }) => {
    const ui = await mount(<LegalFooter />, {});

    const footer = ui.container.querySelector("footer");
    expect(footer).not.toBeNull();
    expect(footer?.textContent).toBe("");
    expect(links(ui.container)).toEqual([]);
  });

  it("lists only the pages written, in the footer", async ({ expect }) => {
    const ui = await mount(<LegalFooter />, { notice: true, terms: true });

    expect(links(ui.container)).toEqual([
      ["Legal notice", "/legal"],
      ["Terms of use", "/terms"],
    ]);
  });

  it("says nothing under the sign-up form while neither the terms nor the privacy policy is written", async ({
    expect,
  }) => {
    const ui = await mount(<LegalConsent />, { notice: true });

    expect(ui.container.textContent).toBe("");
  });

  it("accepts both pages under the sign-up form once both are written", async ({
    expect,
  }) => {
    const ui = await mount(<LegalConsent />, { privacy: true, terms: true });

    expect(ui.container.textContent).toBe(
      "By creating an account you accept the Terms of use and the Privacy policy.",
    );
    expect(links(ui.container)).toEqual([
      ["Terms of use", "/terms"],
      ["Privacy policy", "/privacy"],
    ]);
  });

  it("names only the page that exists, in French too", async ({ expect }) => {
    const ui = await mount(<LegalConsent />, { privacy: true }, "fr");

    expect(ui.container.textContent).toBe(
      "En créant un compte, vous acceptez la politique de confidentialité.",
    );
    expect(links(ui.container)).toEqual([
      ["politique de confidentialité", "/privacy"],
    ]);
  });
});
