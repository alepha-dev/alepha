import { act, cleanup, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaContext } from "alepha/react";
import { WebSocketClient } from "alepha/websocket";
import { afterEach, describe, it } from "vitest";

import { MemberFeedHub } from "../services/MemberFeedHub.ts";
import MemberFeedSocket from "./MemberFeedSocket.tsx";

/**
 * A client whose socket opens when the spec says so.
 */
class HeldWebSocketClient extends WebSocketClient {
  public open: () => void = () => {};

  override subscribe: WebSocketClient["subscribe"] = (
    _roomId,
    _channel,
    _handler,
    options,
  ) => {
    this.open = () => options?.onConnect?.();
    return () => {};
  };
}

/**
 * When the page reads again what it shows: a frame sent while no socket was
 * open is never replayed (#Q6933).
 */
describe("MemberFeedSocket", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = () => {
    alepha = Alepha.create().with({
      provide: WebSocketClient,
      use: HeldWebSocketClient,
    });
    const dateTime = alepha.inject(DateTimeProvider);
    dateTime.pause();
    const client = alepha.inject(WebSocketClient) as HeldWebSocketClient;
    const seen = { resyncs: 0 };
    alepha.inject(MemberFeedHub).onResync(() => {
      seen.resyncs += 1;
    });
    render(
      <AlephaContext.Provider value={alepha}>
        <MemberFeedSocket userId="me" />
      </AlephaContext.Provider>,
    );
    const connect = () => act(async () => client.open());
    return { dateTime, connect, seen };
  };

  it("does not resync on a first connection that comes at once", async ({
    expect,
  }) => {
    const { dateTime, connect, seen } = mount();
    await dateTime.travel(200);
    await connect();
    expect(seen.resyncs).toBe(0);
  });

  it("resyncs once on a first connection that was slow to come", async ({
    expect,
  }) => {
    const { dateTime, connect, seen } = mount();
    // The first attempt failed, and the second one came a second later.
    await dateTime.travel(1000);
    expect(seen.resyncs).toBe(0);
    await connect();
    expect(seen.resyncs).toBe(1);
  });

  it("resyncs on every reconnection, however prompt", async ({ expect }) => {
    const { connect, seen } = mount();
    await connect();
    await connect();
    await connect();
    expect(seen.resyncs).toBe(2);
  });
});
