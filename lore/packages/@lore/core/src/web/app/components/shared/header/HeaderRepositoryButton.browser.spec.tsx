import { cleanup, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, it } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { I18n } from "../../../services/I18n.ts";
import HeaderRepositoryButton from "./HeaderRepositoryButton.tsx";

/**
 * The project header's git logo (#Q4794): it opens the project's repository
 * in a new tab when the project names one, and is absent otherwise, and
 * off-project.
 */
describe("HeaderRepositoryButton", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    project:
      | "none"
      | {
          repositoryUrl?: string;
          repositoryProvider?: "github" | "gitlab" | "lore";
        },
  ) => {
    alepha = Alepha.create().with(AlephaReact).with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    if (project !== "none") {
      alepha.store.set(currentProjectAtom, {
        ...projectFixture({ title: "Acme", slug: "acme" }),
        repositoryUrl: project.repositoryUrl,
        repositoryProvider: project.repositoryProvider,
      });
    }
    return render(
      <AlephaContext.Provider value={alepha}>
        <HeaderRepositoryButton />
      </AlephaContext.Provider>,
    );
  };

  it("opens the repository's page in a new tab when the project names one", async ({
    expect,
  }) => {
    const ui = await mount({
      repositoryUrl: "https://gitlab.com/acme/api.git",
    });

    const link = ui.getByTestId(HeaderRepositoryButton.TEST_ID);
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("https://gitlab.com/acme/api");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("aria-label")).toBe("Repository");
    // Git's logo, drawn in the cluster's colour.
    expect(link.querySelector("svg")?.getAttribute("fill")).toBe(
      "currentColor",
    );
  });

  it("opens a Lore Git repository in the same tab (#Q5379)", async ({
    expect,
  }) => {
    const ui = await mount({
      repositoryUrl: "https://lore.example/acme/api.git",
      repositoryProvider: "lore",
    });

    const link = ui.getByTestId(HeaderRepositoryButton.TEST_ID);
    expect(link.getAttribute("href")).toBe(
      "https://lore.example/acme/code/api",
    );
    expect(link.getAttribute("target")).toBeNull();
    expect(link.getAttribute("rel")).toBeNull();
  });

  it("is absent without a repository, and off-project", async ({ expect }) => {
    const bare = await mount({});
    expect(bare.queryByTestId(HeaderRepositoryButton.TEST_ID)).toBeNull();
    cleanup();
    await alepha?.stop();

    const off = await mount("none");
    expect(off.queryByTestId(HeaderRepositoryButton.TEST_ID)).toBeNull();
  });
});
