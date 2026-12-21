import {
  NotificationChime,
  type NotificationChimePlayOptions,
} from "@alepha/ui/shell";
import {
  MemberFeedHub,
  NotificationSoundPreference,
  notificationSoundAtom,
} from "@lore/core/web";
import { act, cleanup, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { ChatFeedKind } from "../../../schemas/index.ts";
import { activeChatRoomAtom } from "../atoms/activeChatRoomAtom.ts";
import ChatChimeListener from "./ChatChimeListener.tsx";

const ME = "11111111-1111-4111-8111-111111111111";
const ADA = "22222222-2222-4222-8222-222222222222";
const ROOM = "33333333-3333-4333-8333-333333333333";
const OTHER_ROOM = "44444444-4444-4444-8444-444444444444";

/**
 * The chime, recorded instead of played.
 */
class RecordingChime extends NotificationChime {
  public plays: NotificationChimePlayOptions[] = [];
  public dismissed: string[] = [];

  public override dismiss(dedupeKey: string): void {
    this.dismissed.push(dedupeKey);
  }

  public override async play(
    options: NotificationChimePlayOptions = {},
  ): Promise<boolean> {
    this.plays.push(options);
    return true;
  }
}

/**
 * The chat chime on the reader's side (#Q5651): what the server marked
 * `chime: true` plays, unless the reader wrote it, turned this browser's
 * sound off, or is looking at that room.
 */
describe("ChatChimeListener", () => {
  let alepha: Alepha | undefined;
  let hidden = false;
  const restores: Array<() => void> = [];

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    hidden = false;
    localStorage.clear();
    const previous = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });
    restores.push(() => {
      if (previous) {
        Object.defineProperty(document, "hidden", previous);
      } else {
        delete (document as unknown as Record<string, unknown>).hidden;
      }
    });
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    while (restores.length) {
      restores.pop()?.();
    }
  });

  const mount = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(MemberFeedHub)
      .with({ provide: NotificationChime, use: RecordingChime });
    alepha.inject(NotificationSoundPreference);
    await alepha.start();
    const app = alepha;
    render(
      <AlephaContext.Provider value={app}>
        <ChatChimeListener userId={ME} />
      </AlephaContext.Provider>,
    );
    return {
      alepha: app,
      chime: app.inject(NotificationChime) as RecordingChime,
      receive: (frame: Record<string, unknown>) =>
        act(() =>
          app.inject(MemberFeedHub).publish({
            kind: ChatFeedKind.CHAT,
            data: frame,
          }),
        ),
    };
  };

  const message = (
    id: string,
    options: { author?: string; room?: string; chime?: boolean; type?: string },
  ) => ({
    type: options.type ?? "message.created",
    projectId: 1,
    roomId: options.room ?? ROOM,
    chime: options.chime,
    message: {
      id,
      roomId: options.room ?? ROOM,
      authorId: options.author ?? ADA,
      body: "hi",
    },
  });

  it("chimes a direct message or a mention, from any page", async ({
    expect,
  }) => {
    const { chime, receive } = await mount();

    receive(message("m-1", { chime: true }));
    receive(message("m-2", { chime: true, type: "message.updated" }));

    expect(chime.plays).toEqual([{ dedupeKey: "m-1" }, { dedupeKey: "m-2" }]);
  });

  it("stays quiet for a message not meant for the reader", async ({
    expect,
  }) => {
    const { chime, receive } = await mount();

    receive(message("m-1", {}));
    receive(message("m-2", { chime: false }));
    receive({ type: "typing", projectId: 1, roomId: ROOM, userId: ADA });

    expect(chime.plays).toEqual([]);
  });

  it("stays quiet for the reader's own message", async ({ expect }) => {
    const { chime, receive } = await mount();

    receive(message("m-1", { chime: true, author: ME }));

    expect(chime.plays).toEqual([]);
  });

  it("stays quiet for the room on screen, unless the tab is hidden", async ({
    expect,
  }) => {
    const { alepha, chime, receive } = await mount();
    act(() => {
      alepha.store.set(activeChatRoomAtom, { projectId: 1, roomId: ROOM });
    });

    receive(message("m-1", { chime: true }));
    receive(message("m-2", { chime: true, room: OTHER_ROOM }));
    hidden = true;
    receive(message("m-3", { chime: true }));

    expect(chime.plays).toEqual([{ dedupeKey: "m-2" }, { dedupeKey: "m-3" }]);
    // The message read where it landed is taken for the other tabs too.
    expect(chime.dismissed).toEqual(["m-1"]);
  });

  it("stays quiet when this browser's sound is off, and follows other tabs", async ({
    expect,
  }) => {
    localStorage.setItem(NotificationSoundPreference.KEY, "0");
    const { alepha, chime, receive } = await mount();
    expect(alepha.store.get(notificationSoundAtom)?.enabled).toBe(false);

    receive(message("m-1", { chime: true }));
    expect(chime.plays).toEqual([]);

    // Another tab turns it back on.
    localStorage.removeItem(NotificationSoundPreference.KEY);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: NotificationSoundPreference.KEY }),
      );
    });
    receive(message("m-2", { chime: true }));
    expect(chime.plays).toEqual([{ dedupeKey: "m-2" }]);
  });

  it("keeps the switch in this browser", async ({ expect }) => {
    const { alepha } = await mount();
    const preference = alepha.inject(NotificationSoundPreference);

    act(() => {
      preference.set(false);
    });
    expect(localStorage.getItem(NotificationSoundPreference.KEY)).toBe("0");
    expect(alepha.store.get(notificationSoundAtom)?.enabled).toBe(false);

    act(() => {
      preference.set(true);
    });
    expect(localStorage.getItem(NotificationSoundPreference.KEY)).toBeNull();
    expect(alepha.store.get(notificationSoundAtom)?.enabled).toBe(true);
  });
});
