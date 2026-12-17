import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { describe, expect, it } from "vitest";

import type { ArtifactDetail } from "../../../../../api/schemas/artifactDetailSchema.ts";
import type { ArtifactResource } from "../../../../../api/schemas/artifactResourceSchema.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import ArtifactNewCopyDialog from "./ArtifactNewCopyDialog.tsx";

const aProject = projectFixture({ title: "Alepha", slug: "alepha" });

const INSTANCE_ID = "00000000-0000-4000-8000-000000000001";
const MACHINE_ID = "00000000-0000-4000-8000-000000000002";
const ACCOUNT_ID = "00000000-0000-4000-8000-000000000004";

const variant: ArtifactResource = {
  id: "00000000-0000-4000-8000-000000000003",
  projectId: 1,
  app: "docs",
  tag: "1.0.0",
  runtime: "node",
  runtimes: ["node"],
  format: "archive",
  sha256: "a".repeat(64),
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

/**
 * The same build packed for Cloudflare, which no machine runs.
 */
const workerdVariant: ArtifactResource = {
  ...variant,
  runtime: "workerd",
  runtimes: ["workerd"],
};

const detailOf = (picked: ArtifactResource): ArtifactDetail => ({
  app: "docs",
  tag: "1.0.0",
  pushedAt: picked.updatedAt,
  variants: [picked],
  copies: [],
  deployments: [],
});

/**
 * Same substitution seam as `AppCreateDialog`'s spec.
 */
class RecordingLinkProvider extends LinkProvider {
  public calls: string[] = [];
  public bodies: Record<string, any> = {};
  public responses: Record<string, unknown> = {};

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, action: string) => {
          const fn = async (config: { body?: unknown } = {}) => {
            this.calls.push(action);
            this.bodies[action] = config.body;
            const answer = this.responses[action];
            if (answer instanceof Error) throw answer;
            return answer ?? {};
          };
          fn.can = () => true;
          return fn;
        },
      },
    );
  }
}

describe("ArtifactNewCopyDialog", () => {
  const mount = async (
    responses: Record<string, unknown> = {},
    picked: ArtifactResource = variant,
  ) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: RecordingLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(ShipI18n);
    await alepha.start();
    alepha.store.set(currentProjectAtom, aProject);
    alepha.store.set(currentInstancesAtom, []);

    const links = alepha.inject(LinkProvider) as RecordingLinkProvider;
    links.responses = {
      listMachines: {
        items: [{ id: MACHINE_ID, slug: "vps-acme" }],
      },
      listAccounts: {
        items: [{ id: ACCOUNT_ID, name: "Acme Cloudflare", status: "valid" }],
      },
      createApp: {
        id: INSTANCE_ID,
        projectId: 1,
        ephemeral: false,
        app: "docs",
        env: "staging",
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
      ...responses,
    };

    const created: Array<[string, boolean]> = [];
    render(
      <AlephaContext.Provider value={alepha}>
        <ArtifactNewCopyDialog
          open
          onOpenChange={() => {}}
          detail={detailOf(picked)}
          variant={picked}
          onCreated={(env, deployed) => created.push([env, deployed])}
        />
      </AlephaContext.Provider>,
    );

    return { links, created };
  };

  /**
   * Polled on a timer, not with `waitFor`: a click mutates the DOM, `waitFor`
   * runs again on every mutation, and an empty list would click for ever
   * without its timeout ever firing.
   */
  const openTargets = async () => {
    await expect
      .poll(() => {
        const trigger = document.querySelector("button[role=combobox]");
        if (!trigger) return 0;
        if (!document.querySelector("[role=option]")) {
          fireEvent.click(trigger);
        }
        return document.querySelectorAll("[role=option]").length;
      })
      .toBeGreaterThan(0);
  };

  const options = () =>
    [...document.querySelectorAll("[role=option]")].map(
      (it) => it.textContent ?? "",
    );

  const fill = async () => {
    const env = document.querySelector<HTMLInputElement>(
      "[data-testid=artifact-new-copy] input[type=text], [data-testid=artifact-new-copy] input:not([type])",
    );
    fireEvent.change(env as HTMLInputElement, { target: { value: "Staging" } });
    await openTargets();
    fireEvent.click(
      [...document.querySelectorAll("[role=option]")].find((it) =>
        it.textContent?.includes("vps-acme"),
      ) as Element,
    );
  };

  const submit = () =>
    fireEvent.submit(
      document.querySelector("[data-testid=artifact-new-copy]") as Element,
    );

  it("offers a node build the lent machines, never an account", async ({
    expect,
  }) => {
    await mount();

    await openTargets();

    expect(options()).toEqual(["vps-acme"]);
  });

  it("offers a workerd build the Cloudflare account, never a machine", async ({
    expect,
  }) => {
    await mount({}, workerdVariant);

    await openTargets();

    expect(options()).toContainEqual(
      expect.stringContaining("Acme Cloudflare"),
    );
    expect(options()).not.toContain("vps-acme");
  });

  it("creates the copy under the build's app, then its machine, then deploys", async ({
    expect,
  }) => {
    const { links, created } = await mount();
    await fill();

    submit();

    await waitFor(() => expect(created).toEqual([["staging", true]]));
    expect(links.calls.filter((it) => !it.startsWith("list"))).toEqual([
      "createApp",
      "updateApp",
      "startDeploy",
    ]);
    expect(links.bodies.createApp).toMatchObject({
      app: "docs",
      env: "staging",
    });
    expect(links.bodies.updateApp).toEqual({ machineId: MACHINE_ID });
    expect(links.bodies.startDeploy).toEqual({
      tag: "1.0.0",
      artifactId: variant.id,
    });
  });

  it("stops at a refused create, with the reason in the dialog", async ({
    expect,
  }) => {
    const { links, created } = await mount({
      createApp: new Error("That copy already exists."),
    });
    await fill();

    submit();

    await waitFor(() =>
      expect(document.body.textContent).toContain("already exists"),
    );
    expect(links.calls).not.toContain("startDeploy");
    expect(created).toEqual([]);
  });

  it("still lands on the copy when its first deploy is refused", async ({
    expect,
  }) => {
    const { created } = await mount({
      startDeploy: new Error("A secret is missing."),
    });
    await fill();

    submit();

    await waitFor(() => expect(created).toEqual([["staging", true]]));
  });
});
