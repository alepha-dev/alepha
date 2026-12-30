import { DialogProvider, Toaster } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  BotConsent,
  currentProjectAtom,
  I18n,
  PinnedPromptsSlot,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { ProjectErrorResource } from "../../../../../api/schemas/projectErrorResourceSchema.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import ProjectErrors from "./ProjectErrors.tsx";

const error = (
  over: Partial<ProjectErrorResource> & { id: number; name: string },
): ProjectErrorResource =>
  ({
    fingerprint: `fingerprint-${over.id}`,
    message: `message ${over.id}`,
    status: "open",
    origin: "client",
    count: 1,
    firstSeenAt: "2026-11-01T10:00:00.000Z",
    lastSeenAt: "2026-11-20T10:00:00.000Z",
    ...over,
  }) as ProjectErrorResource;

const TRUSTED = "2026-11-21T10:00:00.000Z";

/**
 * The project's errors, as the server holds them, and every read of the list.
 */
const world = {
  items: [] as ProjectErrorResource[],
  queries: [] as Record<string, unknown>[],
};

/**
 * Answers the list as `ProjectErrorController` does: the filters narrow the
 * rows, the two counts are the whole project's.
 */
class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    const change = (id: number, over: Partial<ProjectErrorResource>) => {
      world.items = world.items.map((it) =>
        it.id === id ? { ...it, ...over } : it,
      );
    };
    type Call = { params: { errorId: number } };
    return virtualClientFake({
      listProjectErrors: async ({ query }: { query: Record<string, any> }) => {
        world.queries.push(query);
        const open = world.items.filter((it) => it.status === "open");
        const items = world.items.filter(
          (it) =>
            (!query.status || query.status.includes(it.status)) &&
            (!query.type || (query.type === "violation") === !!it.violation) &&
            (!query.trusted ||
              (query.trusted === "trusted") === !!it.trustedAt) &&
            (!query.sigilId || it.sigilId === query.sigilId),
        );
        return {
          items,
          total: items.length,
          hasMore: false,
          openCount: open.length,
          awaitingTrust: open.filter((it) => !it.trustedAt).length,
          sigils: [],
        };
      },
      trustProjectError: async ({ params }: Call) =>
        change(params.errorId, { trustedAt: TRUSTED }),
      untrustProjectError: async ({ params }: Call) =>
        change(params.errorId, { trustedAt: undefined }),
      resolveProjectError: async ({ params }: Call) =>
        change(params.errorId, { status: "resolved" }),
      deleteProjectError: async ({ params }: Call) => {
        world.items = world.items.filter((it) => it.id !== params.errorId);
      },
    });
  }
}

/**
 * The pages a row points at.
 */
class Routes {
  projectError = $page({
    name: "projectError",
    path: "/:projectSlug/errors/:errorId",
    component: () => null,
  });
  app = $page({
    name: "app",
    path: "/:projectSlug/apps/:app/:env",
    component: () => null,
  });
}

/**
 * The Errors inbox's presets rail (#Q6587).
 */
describe("ProjectErrors", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    world.items = [];
    world.queries = [];
    cleanup();
    window.localStorage.clear();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async () => {
    world.items = [
      error({ id: 1, name: "UntrustedCrash" }),
      error({ id: 2, name: "TrustedCrash", trustedAt: TRUSTED }),
      error({
        id: 3,
        name: "SlowRoute",
        violation: { rule: "slow-request" },
      } as never),
      error({ id: 4, name: "OldCrash", status: "resolved" }),
    ];
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(Routes);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    alepha.inject(BotConsent);
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectErrors />
          <Toaster />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findAllByTestId("error-open");
  };

  const names = () =>
    screen.queryAllByTestId("error-open").map((it) => it.textContent);
  const preset = (key: string) =>
    document.querySelector(`[data-preset="${key}"]`) as HTMLElement;
  const lit = () =>
    [...document.querySelectorAll('[data-preset][aria-pressed="true"]')].map(
      (it) => it.getAttribute("data-preset"),
    );
  const count = (key: string) =>
    preset(key).querySelector('[data-slot="data-table-preset-count"]')
      ?.textContent;
  const counts = () => [count("open"), count("untrusted"), count("triage")];
  const act = async (name: string, action: string) => {
    const row = screen.getByText(name).closest("tr") as HTMLElement;
    fireEvent.click(
      within(row).getByRole("button", { name: "Open row actions" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: action }));
  };

  it("opens on Open, and each preset lists what it says", async ({
    expect,
  }) => {
    await show();
    expect(lit()).toEqual(["open"]);
    expect(names()).toEqual(["UntrustedCrash", "TrustedCrash", "SlowRoute"]);

    for (const [key, expected] of [
      ["untrusted", ["UntrustedCrash", "SlowRoute"]],
      ["triage", ["TrustedCrash"]],
      ["crashes", ["UntrustedCrash", "TrustedCrash"]],
      ["violations", ["SlowRoute"]],
      ["resolved", ["OldCrash"]],
      ["all", ["UntrustedCrash", "TrustedCrash", "SlowRoute", "OldCrash"]],
      ["open", ["UntrustedCrash", "TrustedCrash", "SlowRoute"]],
    ] as const) {
      fireEvent.click(preset(key));
      await waitFor(() => expect(names()).toEqual(expected));
      expect(lit()).toEqual([key]);
    }
  });

  it("counts the whole project on the first three, whatever the filter, with one read per view", async ({
    expect,
  }) => {
    await show();
    await waitFor(() => expect(counts()).toEqual(["3", "2", "1"]));
    expect(world.queries).toHaveLength(1);

    fireEvent.click(preset("resolved"));
    await waitFor(() => expect(names()).toEqual(["OldCrash"]));
    expect(counts()).toEqual(["3", "2", "1"]);
    expect(count("resolved")).toBeUndefined();
    expect(world.queries).toHaveLength(2);
  });

  it("moves the counts with a trust, a withdrawn trust, a resolve and a delete", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(preset("untrusted"));
    await waitFor(() =>
      expect(names()).toEqual(["UntrustedCrash", "SlowRoute"]),
    );

    await act("UntrustedCrash", "Trust");
    await waitFor(() => expect(names()).toEqual(["SlowRoute"]));
    await waitFor(() => expect(counts()).toEqual(["3", "1", "2"]));

    fireEvent.click(preset("triage"));
    await waitFor(() =>
      expect(names()).toEqual(["UntrustedCrash", "TrustedCrash"]),
    );
    await act("TrustedCrash", "Withdraw trust");
    await waitFor(() => expect(counts()).toEqual(["3", "2", "1"]));

    await waitFor(() => expect(names()).toEqual(["UntrustedCrash"]));
    await act("UntrustedCrash", "Resolve");
    // The last trusted one is gone: a zero draws no badge.
    await waitFor(() => expect(counts()).toEqual(["2", "2", undefined]));

    fireEvent.click(preset("untrusted"));
    await waitFor(() => expect(names()).toEqual(["TrustedCrash", "SlowRoute"]));
    await act("SlowRoute", "Delete");
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(counts()).toEqual(["1", "1", undefined]));
  });
});
