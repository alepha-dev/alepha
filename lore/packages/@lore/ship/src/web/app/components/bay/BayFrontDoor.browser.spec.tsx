import { DialogProvider } from "@alepha/ui";
import type { OwnedHostResource } from "@lore/core/schemas";
import { currentHostAtom, I18n } from "@lore/core/web";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import BayFrontDoor from "./BayFrontDoor.tsx";

/**
 * Every client call answered from `answers`, by action name.
 */
const answers: Record<string, unknown> = {};

class ScriptedLinks extends LinkProvider {
  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(async () => answers[name] ?? { items: [] }, {
            can: () => true,
          }),
      },
    );
  }
}

const host = (
  can: string[],
  extra: Partial<OwnedHostResource> = {},
): OwnedHostResource =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    slug: "ovh-1",
    type: "bay",
    online: true,
    overdue: false,
    deployAllowed: true,
    jobsAllowed: false,
    agentHost: false,
    collectSeries: false,
    statsIntervalSeconds: 1800,
    acceptedRuntimes: ["node"],
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    project: { id: 7, title: "Acme", slug: "acme" },
    can,
    projects: [],
    ...extra,
  }) as OwnedHostResource;

const tunnelled = {
  frontDoor: "cloudflare",
  tunnelId: "tunnel-1",
  tunnelTokenAckAt: "2026-12-01T10:05:00.000Z",
  publicListeners: "open",
  frontDoorDomains: ["shop.example.app"],
} as Partial<OwnedHostResource>;

/**
 * The console's Front door tab (#Q4861): the state of the tunnel, the
 * public ports, and each domain Lore deploys there with its buttons.
 */
describe("BayFrontDoor", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    for (const key of Object.keys(answers)) delete answers[key];
  });

  const show = async (can: string[], extra: Partial<OwnedHostResource>) => {
    cleanup();
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: ScriptedLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentHostAtom, host(can, extra));
    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <BayFrontDoor />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("offers to turn it on with a Cloudflare host", async ({ expect }) => {
    await show(["host:read", "host:update"], { frontDoor: "none" });

    expect(screen.getByTestId("front-door").textContent).toContain("None");
    expect(screen.getByTestId("front-door-enable")).toBeTruthy();
    expect(screen.queryByTestId("front-door-ports")).toBeNull();
  });

  it("lists each domain with its state, and proposes closing only once every one is adopted", async ({
    expect,
  }) => {
    answers.getHostInventory = {
      inventory: {
        machine: {
          frontDoor: {
            supported: true,
            replicas: 2,
            replicasReady: 2,
            connections: 8,
          },
        },
      },
    };
    answers.getHostFrontDoor = {
      served: ["blog.example.app", "shop.example.app"],
      adopted: ["shop.example.app"],
      unadopted: ["blog.example.app"],
      unknown: ["old.example.app"],
      closeProposed: false,
      replaced: [{ hostname: "shop.example.app", was: "A 203.0.113.7" }],
    };

    await show(["host:read", "host:update"], tunnelled);

    await waitFor(() => screen.getByTestId("front-door-domains"));
    const rows = screen
      .getAllByTestId("front-door-domain")
      .map((row) => [row.dataset.domain, row.textContent]);
    expect(rows).toEqual([
      ["blog.example.app", expect.stringContaining("Not adopted")],
      ["shop.example.app", expect.stringContaining("Through the tunnel")],
      ["old.example.app", expect.stringContaining("Unknown to Lore")],
    ]);
    expect(screen.getByTestId("front-door-replaced").textContent).toBe(
      "Before: A 203.0.113.7",
    );
    expect(screen.getAllByTestId("front-door-adopt")).toHaveLength(1);
    expect(screen.getAllByTestId("front-door-release")).toHaveLength(1);
    expect(screen.getByTestId("front-door-ports").textContent).toContain(
      "Still exposed",
    );
    expect(
      (screen.getByTestId("front-door-close") as HTMLButtonElement).disabled,
    ).toBe(true);
    await waitFor(() =>
      expect(screen.getByTestId("front-door").textContent).toContain("2 / 2"),
    );
  });

  it("gives a reader the state and no button", async ({ expect }) => {
    answers.getHostFrontDoor = {
      served: ["shop.example.app"],
      adopted: [],
      unadopted: ["shop.example.app"],
      unknown: [],
      closeProposed: false,
      replaced: [],
    };

    await show(["host:read"], tunnelled);

    await waitFor(() => screen.getByTestId("front-door-domains"));
    expect(screen.getByTestId("front-door-domain").textContent).toContain(
      "Waiting for the tunnel",
    );
    expect(screen.queryByTestId("front-door-adopt")).toBeNull();
    expect(screen.queryByTestId("front-door-close")).toBeNull();
    expect(screen.queryByTestId("front-door-rotate")).toBeNull();
  });
});
