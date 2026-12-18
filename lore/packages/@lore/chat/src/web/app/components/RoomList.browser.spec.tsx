import { SidebarProvider } from "@alepha/ui";
import { I18n } from "@lore/core/web";
import { cleanup, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import RoomList from "./RoomList.tsx";

const NOW = Date.parse("2026-11-19T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const room = (
  name: string,
  options: {
    private?: boolean;
    lastAt?: number;
    archived?: boolean;
    createdAt?: number;
    position?: number;
  } = {},
): ChatRoomResource => ({
  id: crypto.randomUUID(),
  projectId: 1,
  name,
  private: options.private ?? false,
  createdAt: new Date(options.createdAt ?? NOW - 30 * DAY).toISOString(),
  memberCount: 2,
  joined: true,
  ...(options.position !== undefined ? { position: options.position } : {}),
  ...(options.archived
    ? { archivedAt: new Date(NOW - DAY).toISOString() }
    : {}),
  ...(options.lastAt !== undefined
    ? {
        lastMessage: {
          id: crypto.randomUUID(),
          createdAt: new Date(options.lastAt).toISOString(),
          preview: `last in ${name}`,
        },
      }
    : {}),
});

/**
 * The Chat page's room list (#E161, #Q3929, #Q4940): one flat list in manager
 * position order, then creation order, which nothing said in a room changes.
 */
describe("RoomList", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    rooms: ChatRoomResource[],
    unread: Record<string, number> = {},
    selected?: string,
    loading?: boolean,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const byName = new Map(rooms.map((it) => [it.name, it]));
    const counts = new Map(
      Object.entries(unread).map(([name, count]) => [
        byName.get(name)!.id,
        { unread: count, mentions: 0 },
      ]),
    );
    return render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <RoomList
            rooms={rooms}
            unread={counts}
            selectedId={selected ? byName.get(selected)!.id : undefined}
            onOpen={() => {}}
            loading={loading}
          />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );
  };

  const shown = () =>
    screen
      .queryAllByTestId("chat-room-row")
      .map((row) => row.getAttribute("data-room"));

  it("orders rooms oldest first, whatever is unread or newest", async ({
    expect,
  }) => {
    await mount(
      [
        room("zeta", { createdAt: NOW - 40 * DAY, lastAt: NOW - 2 * DAY }),
        room("alpha", { createdAt: NOW - 10 * DAY, lastAt: NOW - 60_000 }),
        room("mid", { createdAt: NOW - 20 * DAY, lastAt: NOW - 60_000 }),
      ],
      { alpha: 3 },
    );

    expect(shown()).toEqual(["zeta", "mid", "alpha"]);
  });

  it("puts the rooms a manager placed first, in their order", async ({
    expect,
  }) => {
    await mount([
      room("old", { createdAt: NOW - 40 * DAY, lastAt: NOW - 60_000 }),
      room("second", { createdAt: NOW - 20 * DAY, position: 1, lastAt: NOW }),
      room("first", { createdAt: NOW - 10 * DAY, position: 0, lastAt: NOW }),
    ]);

    expect(shown()).toEqual(["first", "second", "old"]);
  });

  it("breaks a tie on the creation date by name", async ({ expect }) => {
    await mount(
      [
        room("design", { lastAt: NOW - 3 * 60_000 }),
        room("general", { lastAt: NOW - 60_000 }),
        room("release", { lastAt: NOW - 2 * DAY }),
      ],
      { release: 2 },
    );

    expect(shown()).toEqual(["design", "general", "release"]);
  });

  it("shows inactive and archived rooms directly in the flat list with no quiet-rooms toggle", async ({
    expect,
  }) => {
    await mount([
      room("general", { lastAt: NOW - 60_000 }),
      room("old", { lastAt: NOW - 9 * DAY }),
      room("never"),
      room("closed", { lastAt: NOW - 60_000, archived: true }),
    ]);

    expect(shown()).toEqual(["closed", "general", "never", "old"]);
    expect(screen.queryByText(/quiet rooms/i)).toBeNull();
  });

  it("draws skeleton rows while the rooms load, never No rooms yet., and says it once they came back empty (#Q4912)", async ({
    expect,
  }) => {
    const loading = await mount([], {}, undefined, true);
    expect(loading.getAllByTestId("chat-room-skeleton")).toHaveLength(4);
    expect(loading.queryByText("No rooms yet.")).toBeNull();
    loading.unmount();
    await alepha?.stop();

    const empty = await mount([]);
    expect(empty.queryAllByTestId("chat-room-skeleton")).toHaveLength(0);
    expect(empty.getByText("No rooms yet.")).toBeTruthy();
  });

  it("renders selected room as an active SidebarMenuButton so tiles active styling applies by construction (#Q5578)", async ({
    expect,
  }) => {
    await mount([room("general"), room("shipping")], {}, "shipping");

    const shipping = screen
      .getAllByTestId("chat-room-row")
      .find((el) => el.getAttribute("data-room") === "shipping")!;
    const general = screen
      .getAllByTestId("chat-room-row")
      .find((el) => el.getAttribute("data-room") === "general")!;

    expect(shipping.getAttribute("data-sidebar")).toBe("menu-button");
    expect(shipping.hasAttribute("data-active")).toBe(true);
    expect(general.hasAttribute("data-active")).toBe(false);
  });

  it("preserves discreet size-3.5 hash and size-3 private lock icon classes without [&_svg]:size-auto (#Q5606)", async ({
    expect,
  }) => {
    await mount([room("secret-room", { private: true })]);

    const row = screen.getByTestId("chat-room-row");
    expect(row.className).not.toContain("[&_svg]:size-auto");
    expect(row.className).toContain("[&_svg:not([class*='size-'])]:size-4");

    const hashSvg = row.querySelector("svg");
    expect(hashSvg).toBeTruthy();
    expect(hashSvg!.getAttribute("class")).toContain("size-3.5");

    const lockTrigger = screen.getByTestId("chat-room-private");
    const lockSvg = lockTrigger.querySelector("svg");
    expect(lockSvg).toBeTruthy();
    expect(lockSvg!.getAttribute("class")).toContain("size-3");
  });

  it("renders plain backgroundless, borderless unread and mention counts instead of Badge pills (#Q5627)", async ({
    expect,
  }) => {
    const general = room("general");
    const alerts = room("alerts");
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const counts = new Map([
      [general.id, { unread: 4, mentions: 0 }],
      [alerts.id, { unread: 5, mentions: 2 }],
    ]);

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <RoomList
            rooms={[general, alerts]}
            unread={counts}
            onOpen={() => {}}
          />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    const rows = screen.getAllByTestId("chat-room-row");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.querySelector('[data-slot="badge"]')).toBeNull();
    }

    const generalRow = rows.find(
      (row) => row.getAttribute("data-room") === "general",
    )!;
    const alertsRow = rows.find(
      (row) => row.getAttribute("data-room") === "alerts",
    )!;

    const generalCount = generalRow.querySelector(
      '[data-testid="chat-unread-count"]',
    );
    expect(generalCount?.textContent).toBe("4");
    expect(generalCount?.getAttribute("data-tone")).toBe("primary");
    expect(generalCount?.className).toContain("text-primary-text");
    expect(generalCount?.className).toContain("font-semibold");
    expect(generalCount?.className).toContain("tabular-nums");

    const alertsCount = alertsRow.querySelector(
      '[data-testid="chat-unread-count"]',
    );
    expect(alertsCount?.textContent).toBe("@2");
    expect(alertsCount?.getAttribute("data-tone")).toBe("danger");
    expect(alertsCount?.className).toContain("text-danger-text");
    expect(alertsCount?.className).toContain("tabular-nums");
  });
});
