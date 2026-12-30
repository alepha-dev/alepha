import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ShipI18n } from "../../../services/ShipI18n.ts";
import StackServiceLogs from "./StackServiceLogs.tsx";

let hidden = false;
Object.defineProperty(document, "hidden", {
  configurable: true,
  get: () => hidden,
});

/**
 * The server: what it answers each logs request with, which a spec moves, and
 * the requests it was asked for. A request with no answer fails.
 */
class FakeLinkProvider extends LinkProvider {
  answers: Record<string, string> = { r1: "pending" };
  asked: string[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      readStackLogs: async (args: { params: { request: string } }) => {
        const { request } = args.params;
        this.asked.push(request);
        const status = this.answers[request];
        if (!status) throw new AlephaError("No answer (spec)");
        return { status, lines: [{ raw: `lines of ${request}` }] };
      },
    });
  }
}

/**
 * The log viewer asks for the machine's answer until it is in, and starts
 * over with the next request.
 */
describe("StackServiceLogs, its poll", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    hidden = false;
  });

  const mount = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
      permissions: ["*"],
    } as never);
    const app = alepha;
    const server = app.inject(FakeLinkProvider);
    const dateTime = app.inject(DateTimeProvider);
    dateTime.pause();
    // Long enough for a read that was sent to be answered, and for the poll
    // to start or stop on its answer.
    const settle = () =>
      act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    const travel = async (seconds: number) => {
      await act(() => dateTime.travel([seconds, "seconds"]));
      await settle();
    };
    const page = (request: string) => (
      <AlephaContext.Provider value={app}>
        <StackServiceLogs
          target={{ projectId: 1, stackId: "s1", environmentId: "e1" }}
          request={request}
        />
      </AlephaContext.Provider>
    );
    const view = render(page("r1"));
    await waitFor(() => expect(server.asked).toEqual(["r1"]));
    await settle();
    const show = async (request: string) => {
      view.rerender(page(request));
      await settle();
    };
    return { server, travel, show };
  };

  it("reads the answer again every 2 seconds until it is in, then stops", async () => {
    const { server, travel } = await mount();

    await travel(2);
    expect(server.asked).toHaveLength(2);

    server.answers.r1 = "done";
    await travel(2);
    expect(server.asked).toHaveLength(3);
    await screen.findByText("lines of r1");

    await travel(20);
    expect(server.asked).toHaveLength(3);
  });

  it("skips its ticks in a hidden tab, and resumes once it is visible", async () => {
    const { server, travel } = await mount();

    hidden = true;
    await travel(2);
    await travel(2);
    expect(server.asked).toHaveLength(1);

    hidden = false;
    await travel(2);
    expect(server.asked).toHaveLength(2);
  });

  it("polls the next request although its first read failed and the one before was answered", async () => {
    const { server, travel, show } = await mount();
    server.answers.r1 = "done";
    await travel(2);
    await screen.findByText("lines of r1");

    await show("r2");
    expect(server.asked.at(-1)).toBe("r2");
    server.answers.r2 = "done";
    await travel(2);
    await screen.findByText("lines of r2");
  });

  it("keeps the lines holding what is typed, and says when none does", async () => {
    const { server, travel } = await mount();
    server.answers.r1 = "done";
    await travel(2);
    await screen.findByText("lines of r1");
    const search = screen.getByRole("textbox", { name: "Filter lines" });

    fireEvent.change(search, { target: { value: "OF R1" } });
    expect(screen.getByText("lines of r1")).toBeTruthy();

    fireEvent.change(search, { target: { value: "nowhere" } });
    await screen.findByText("No line matches.");
    expect(screen.queryByText("lines of r1")).toBeNull();
  });
});
