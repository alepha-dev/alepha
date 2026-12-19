import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { PullRequestRef } from "../../../../../api/schemas/pullRequestRefSchema.ts";
import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { ElementReferenceRegistry } from "../../../registries/ElementReferenceRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import { PullRequestShell } from "../../../shell/PullRequestShell.ts";
import InlineTypedReferences from "./InlineTypedReferences.tsx";
import PullRequestReferencePreview from "./PullRequestReferencePreview.tsx";
import { useElementLinks } from "./useElementLinks.ts";

const mockState = {
  refs: [] as PullRequestRef[],
};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listPullRequestRefs: async (input: { query?: { numbers?: string } }) => {
        if (!input.query?.numbers) return mockState.refs;
        const wanted = new Set(
          input.query.numbers.split(",").map((s) => Number(s.trim())),
        );
        return mockState.refs.filter((r) => wanted.has(r.number));
      },
      getPullRequestRef: async (input: { params: { number: number } }) => {
        const found = mockState.refs.find(
          (r) => r.number === input.params.number,
        );
        if (!found) throw new AlephaError("Not found");
        return found;
      },
    });
  }
}

class Routes {
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
}

const PickerProbe = (props: { content: string }) => {
  const { resolve, suggestions } = useElementLinks(
    { kind: "folio", id: "f1", projectId: 7, projectSlug: "acme" },
    props.content,
    "title",
    true,
  );
  const pr42 = resolve("#PR42");
  const pr7 = resolve("#pr7");
  const p42 = resolve("#P42");
  return (
    <div>
      <span data-testid="pr42-href">{pr42?.href ?? ""}</span>
      <span data-testid="pr42-label">{pr42?.label ?? ""}</span>
      <span data-testid="pr7-href">{pr7?.href ?? ""}</span>
      <span data-testid="p42-kind">{p42?.kind ?? ""}</span>
      <span data-testid="suggestions">
        {suggestions.map((s) => `${s.token}:${s.label}`).join("|")}
      </span>
    </div>
  );
};

describe("PullRequestShell & #PR<id> browser references (#Q5696)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    mockState.refs = [];
  });

  const boot = async (projectOverrides?: {
    repositoryUrl?: string;
    repositoryProvider?: "github" | "gitlab" | "lore";
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PullRequestShell);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ id: 7, slug: "acme" }),
      ...projectOverrides,
    });
    return alepha;
  };

  it("resolves [[#PR42]] to native Lore route, [[#PR7]] to external forge URL, populates [[ picker, and keeps #P42 separate", async ({
    expect,
  }) => {
    mockState.refs = [
      {
        number: 42,
        title: "Native PR",
        state: "open",
        checks: "passing",
        review: "approved",
        headRef: "feat/native",
        baseRef: "main",
        codeProvider: "lore",
        url: "https://lore.example/acme/code/pulls/42",
      },
      {
        number: 7,
        title: "GitHub PR",
        state: "merged",
        checks: "passing",
        review: "approved",
        headRef: "feat/gh",
        baseRef: "main",
        codeProvider: "github",
        url: "https://github.com/acme/api/pull/7",
      },
    ];
    const container = await boot();

    render(
      <AlephaContext.Provider value={container}>
        <PickerProbe content="See [[#PR42]], [[#pr7]], and [[#P42]]" />
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("pr42-href").textContent).toBe(
        "/acme/code/pulls/42",
      );
    });
    expect(screen.getByTestId("pr42-label").textContent).toBe("Native PR");
    expect(screen.getByTestId("pr7-href").textContent).toBe(
      "https://github.com/acme/api/pull/7",
    );
    expect(screen.getByTestId("p42-kind").textContent).toBe("broken");
    expect(screen.getByTestId("suggestions").textContent).toContain(
      "#PR42:Native PR",
    );
  });

  it("matches native Lore PR paths and connected external forge paths only", async ({
    expect,
  }) => {
    const container = await boot({
      repositoryUrl: "https://github.com/acme/api",
      repositoryProvider: "github",
    });
    const registry = container.inject(ElementReferenceRegistry);

    expect(registry.match("/acme/code/pulls/42", "acme")?.id).toBe("42");
    expect(registry.match("/other/code/pulls/42", "acme")).toBeUndefined();
    expect(registry.match("/acme/api/pull/7", "acme")?.id).toBe("7");
    expect(registry.match("/unrelated/repo/pull/7", "acme")).toBeUndefined();
  });

  it("renders hover preview card with title, state, checks, review, branches, and author", async ({
    expect,
  }) => {
    mockState.refs = [
      {
        number: 42,
        title: "Add typed PR references",
        state: "open",
        checks: "passing",
        review: "approved",
        headRef: "feat/pr-ref",
        baseRef: "main",
        authorLogin: "ada",
        codeProvider: "lore",
        url: "https://lore.example/acme/code/pulls/42",
      },
    ];
    const container = await boot();

    render(
      <AlephaContext.Provider value={container}>
        <PullRequestReferencePreview projectId={7} id="42" />
      </AlephaContext.Provider>,
    );

    const card = await screen.findByTestId("pr-reference-preview");
    expect(card.textContent).toContain("#PR42");
    expect(card.textContent).toContain("Add typed PR references");
    expect(card.textContent).toContain("Open");
    expect(card.textContent).toContain("Checks passing");
    expect(card.textContent).toContain("Approved");
    expect(card.textContent).toContain("feat/pr-ref → main");
    expect(card.textContent).toContain("@ada");
  });

  it("renders bare #PR42 inline links via InlineTypedReferences", async ({
    expect,
  }) => {
    mockState.refs = [
      {
        number: 42,
        title: "Native PR",
        state: "open",
        checks: "none",
        review: "none",
        headRef: "feat/native",
        baseRef: "main",
        codeProvider: "lore",
        url: "https://lore.example/acme/code/pulls/42",
      },
      {
        number: 7,
        title: "External GitHub PR",
        state: "merged",
        checks: "passing",
        review: "approved",
        headRef: "feat/ext",
        baseRef: "main",
        codeProvider: "github",
        url: "https://github.com/acme/api/pull/7",
      },
    ];
    const container = await boot();

    render(
      <AlephaContext.Provider value={container}>
        <InlineTypedReferences
          text="Check #pr42 and #PR7 before merging"
          projectId={7}
          projectSlug="acme"
        />
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      const links = screen.getAllByTestId("inline-typed-reference");
      expect(links).toHaveLength(2);
      expect(links[0]!.getAttribute("href")).toBe("/acme/code/pulls/42");
      expect(links[0]!.getAttribute("target")).toBeNull();
      expect(links[0]!.textContent).toBe("#PR42");
      expect(links[1]!.getAttribute("href")).toBe(
        "https://github.com/acme/api/pull/7",
      );
      expect(links[1]!.getAttribute("target")).toBe("_blank");
      expect(links[1]!.getAttribute("rel")).toBe("noopener noreferrer");
      expect(links[1]!.textContent).toBe("#PR7");
    });
  });
});
