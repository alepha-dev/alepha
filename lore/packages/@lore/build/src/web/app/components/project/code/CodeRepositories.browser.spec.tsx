import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { BuildI18n } from "../../../services/BuildI18n.ts";
import CodeRepositories from "./CodeRepositories.tsx";

const createdCalls: Array<{
  params: { projectId: number };
  body: { slug: string; defaultBranch?: string };
}> = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      createGitRepository: async (input: {
        params: { projectId: number };
        body: { slug: string; defaultBranch?: string };
      }) => {
        createdCalls.push(input);
        return {
          id: 42,
          projectId: input.params.projectId,
          slug: input.body.slug,
          defaultBranch: input.body.defaultBranch ?? "main",
          cloneUrl: `https://lore.test/acme/${input.body.slug}.git`,
          backend: "local",
          createdAt: "2026-12-18T12:00:00.000Z",
        };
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

  codeRepoHome = $page({
    name: "codeRepoHome",
    path: "/:projectSlug/code/:repoSlug",
    component: () => null,
  });
}

describe("CodeRepositories Create repository UI (#Q5629)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  const stopCurrent = async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  };

  afterEach(async () => {
    createdCalls.length = 0;
    await stopCurrent();
  });

  const mount = async (
    node: ReactNode,
    options: { permissions?: string[] } = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(BuildI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        slug: "acme",
        capabilities: ["build"],
        permissions: options.permissions ?? ["code:read", "code:admin"],
      }),
    );

    const pushed: Array<{ name: string; params: Record<string, unknown> }> = [];
    const router = alepha.inject(ReactRouter);
    router.push = (async (name: string, opts?: { params?: any }) => {
      pushed.push({ name, params: opts?.params ?? {} });
    }) as never;

    render(<AlephaContext value={alepha}>{node}</AlephaContext>);
    return { alepha, pushed };
  };

  it("shows Create repository in the empty state for code:admin and creates + navigates on submit", async ({
    expect,
  }) => {
    const { pushed } = await mount(<CodeRepositories repositories={[]} />);

    const button = screen.getByTestId("code-create-repo-button");
    expect(button.textContent).toContain("Create repository");

    fireEvent.click(button);

    const dialog = await screen.findByTestId("code-create-dialog");
    expect(dialog).toBeTruthy();

    const slugInput = screen.getByTestId(
      "code-create-slug",
    ) as HTMLInputElement;
    const branchInput = screen.getByTestId(
      "code-create-default-branch",
    ) as HTMLInputElement;

    // Pre-filled with project slug in empty state and "main" as default branch.
    expect(slugInput.value).toBe("acme");
    expect(branchInput.value).toBe("main");

    fireEvent.change(slugInput, { target: { value: "backend-api" } });
    fireEvent.change(branchInput, { target: { value: "trunk" } });
    fireEvent.click(screen.getByTestId("code-create-submit"));

    await waitFor(() => {
      expect(createdCalls).toHaveLength(1);
    });
    expect(createdCalls[0]).toEqual({
      params: { projectId: 7 },
      body: { slug: "backend-api", defaultBranch: "trunk" },
    });
    await waitFor(() => {
      expect(pushed).toEqual([
        {
          name: "codeRepoHome",
          params: { projectSlug: "acme", repoSlug: "backend-api" },
        },
      ]);
    });
  });

  it("shows Create repository in the list header for code:admin and hides it for non-admins", async ({
    expect,
  }) => {
    const existing = [
      {
        id: 1,
        projectId: 7,
        slug: "web",
        defaultBranch: "main",
        cloneUrl: "https://lore.test/acme/web.git",
        backend: "local" as const,
        createdAt: "2026-12-18T12:00:00.000Z",
      },
      {
        id: 2,
        projectId: 7,
        slug: "api",
        defaultBranch: "main",
        cloneUrl: "https://lore.test/acme/api.git",
        backend: "local" as const,
        createdAt: "2026-12-18T12:00:00.000Z",
      },
    ];

    await mount(<CodeRepositories repositories={existing} />, {
      permissions: ["code:read", "code:admin"],
    });
    expect(screen.getByTestId("code-create-repo-button")).toBeTruthy();

    await stopCurrent();

    await mount(<CodeRepositories repositories={existing} />, {
      permissions: ["code:read"],
    });
    expect(screen.queryByTestId("code-create-repo-button")).toBeNull();

    await stopCurrent();

    await mount(<CodeRepositories repositories={[]} />, {
      permissions: ["code:read"],
    });
    expect(screen.queryByTestId("code-create-repo-button")).toBeNull();
  });
});
