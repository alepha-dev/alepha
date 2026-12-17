import { DialogProvider } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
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
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import AppDeployPickDialog from "./AppDeployPickDialog.tsx";

/**
 * Every action the dialog calls, with its argument, answered from
 * `responses`. The substitution seam `AppArtifactsList`'s spec uses.
 */
class RecordingLinkProvider extends LinkProvider {
  public calls: Array<{ name: string; args: unknown }> = [];
  public responses: Record<string, unknown> = {};

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => async (args: unknown) => {
          this.calls.push({ name, args });
          return this.responses[name] ?? {};
        },
      },
    );
  }
}

const INSTANCE: AppInstanceResource = {
  id: "00000000-0000-4000-8000-000000000010",
  projectId: 1,
  app: "shop",
  env: "production",
  ephemeral: false,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

const ARCHIVE = "00000000-0000-4000-8000-000000000020";

/**
 * One tag holding one universal archive, `node + workerd + bun` (#Q5007).
 */
const universal = {
  listArtifacts: {
    truncated: false,
    groups: [
      {
        app: "shop",
        tag: "1.4.0",
        pushedAt: "2026-12-12T10:00:00.000Z",
        variants: [
          {
            id: ARCHIVE,
            projectId: 1,
            app: "shop",
            tag: "1.4.0",
            runtime: "node",
            runtimes: ["node", "workerd", "bun"],
            format: "archive",
            sha256: "a".repeat(64),
            size: 4_400_000,
            createdAt: "2026-12-12T10:00:00.000Z",
            updatedAt: "2026-12-12T10:00:00.000Z",
          },
        ],
      },
    ],
  },
};

/**
 * "Deploy new artifact" picks a runtime slice of a universal archive
 * (#Q5023): a Bay copy offers each slice its host runs, a Cloudflare copy
 * the one it runs, with a plain button.
 */
describe("AppDeployPickDialog", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (runnable: string[]) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: RecordingLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ title: "Acme", slug: "acme" }),
    });
    const links = alepha.inject(LinkProvider) as RecordingLinkProvider;
    links.responses = universal;
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AppDeployPickDialog
            open
            onOpenChange={() => {}}
            projectId={1}
            instance={INSTANCE}
            runnable={runnable}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    return links;
  };

  const deploys = (links: RecordingLinkProvider) =>
    links.calls.filter((it) => it.name === "startDeploy").map((it) => it.args);

  it("lists node and bun for a Bay copy, and sends the slice picked with its archive", async ({
    expect,
  }) => {
    const links = await show(["node", "bun"]);
    const button = await screen.findByTestId("app-deploy-1.4.0");
    fireEvent.click(button);
    const bun = await screen.findByTestId("app-deploy-1.4.0-bun");
    expect(screen.getByTestId("app-deploy-1.4.0-node").textContent).toBe(
      "node",
    );
    expect(screen.queryByTestId("app-deploy-1.4.0-workerd")).toBeNull();
    fireEvent.click(bun);
    await waitFor(() =>
      expect(deploys(links)).toEqual([
        {
          params: { projectId: 1, instanceId: INSTANCE.id },
          body: { tag: "1.4.0", artifactId: ARCHIVE, runtime: "bun" },
        },
      ]),
    );
  });

  it("keeps one Deploy button for a Cloudflare copy, which runs one slice", async ({
    expect,
  }) => {
    const links = await show(["workerd"]);
    const button = await screen.findByTestId("app-deploy-1.4.0");
    fireEvent.click(button);
    expect(screen.queryByTestId("app-deploy-1.4.0-workerd")).toBeNull();
    await waitFor(() =>
      expect(deploys(links)).toEqual([
        {
          params: { projectId: 1, instanceId: INSTANCE.id },
          body: { tag: "1.4.0", artifactId: ARCHIVE },
        },
      ]),
    );
  });
});
