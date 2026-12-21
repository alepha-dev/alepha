import {
  HapticsProvider,
  MemoryHapticsProvider,
  NativeBrowserSignIn,
} from "@alepha/capacitor";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { afterEach, describe, expect, it } from "vitest";

import { loreMobileClient } from "./loreMobileClient.ts";
import NativeOffline from "./NativeOffline.tsx";
import NativeSignedOut from "./NativeSignedOut.tsx";
import { NativeStage } from "./NativeStage.ts";

/**
 * The opening without its canvas: a place to draw, and who holds it.
 */
class PlainStage extends NativeStage {
  public held = 0;

  public override claim(): () => void {
    this.held++;
    this.slot = document.body.appendChild(document.createElement("div"));
    return () => void this.held--;
  }
}

class RecordedSignIn {
  public asked: unknown[] = [];
  public fails = false;

  public async signIn(options: unknown): Promise<void> {
    this.asked.push(options);
    if (this.fails) {
      throw new Error("no browser");
    }
  }
}

describe("the app's own screens", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    document.body.innerHTML = "";
    await alepha?.stop();
  });

  const show = async (node: React.ReactNode) => {
    const app = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: HapticsProvider, use: MemoryHapticsProvider })
      .with({ provide: NativeStage, use: PlainStage })
      .with({ provide: NativeBrowserSignIn, use: RecordedSignIn as any })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha = app;
    const stage = app.inject(NativeStage) as PlainStage;
    const signIn = app.inject(NativeBrowserSignIn) as any as RecordedSignIn;
    app.inject(HapticsProvider);
    await app.start();
    const view = render(
      <AlephaContext.Provider value={app}>{node}</AlephaContext.Provider>,
    );
    return { app, stage, signIn, view };
  };

  it("signs in through the browser, for the page the visitor wanted, and holds the opening meanwhile", async () => {
    const { stage, signIn, view } = await show(
      <NativeSignedOut redirect="/acme/quests" />,
    );
    expect(stage.held).toBe(1);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() =>
      expect(signIn.asked).toEqual([
        { clientId: loreMobileClient.clientId, redirect: "/acme/quests" },
      ]),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    view.unmount();
    expect(stage.held).toBe(0);
  });

  it("says when a sign-in did not finish, and nothing when it was refused", async () => {
    const { app, signIn } = await show(<NativeSignedOut />);
    const back = (outcome: "cancelled" | "failed") =>
      act(async () => {
        await app.events.emit("capacitor:auth:browserReturned", { outcome });
      });
    await back("cancelled");
    expect(screen.queryByRole("alert")).toBeNull();
    await back("failed");
    expect(screen.getByRole("alert")).toBeTruthy();

    signIn.fails = true;
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  });

  it("tries again when Lore is out of reach, one try at a time", async () => {
    let tries = 0;
    let done = () => {};
    await show(
      <NativeOffline
        reason="network"
        retry={() => {
          tries++;
          return new Promise((resolve) => {
            done = resolve;
          });
        }}
      />,
    );
    const button = screen.getByRole("button") as HTMLButtonElement;
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(tries).toBe(1);
    await act(async () => done());
    expect(button.disabled).toBe(false);
  });
});
