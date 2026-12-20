import { act, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import TimeAgo from "./TimeAgo.tsx";

/**
 * The two halves of what this component exists for: a relative label a reader
 * can act on, and a server render that does not depend on the clock.
 *
 * The second is the one that cannot be checked by looking. A `fromNow()`
 * string is computed from the current time, so a component that renders it on
 * the server produces different HTML on each side of hydration and React
 * throws #418 - a mismatch that surfaces as a console error on a page that
 * otherwise looks correct. Asserting it here is how the guard stays inside the
 * component instead of being remembered at each call site, which is what the
 * 11-guards-against-42-call-sites count showed does not happen.
 */
describe("TimeAgo", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const setup = async () => {
    alepha = Alepha.create().with(AlephaReact).with(AlephaReactI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    // Pinned, so "an hour ago" cannot become "2 hours ago" between the arrange
    // and the assert.
    const dateTime = alepha.inject(DateTimeProvider);
    dateTime.pause();

    return { alepha, dateTime };
  };

  it("renders the exact datetime on the server, never the relative one", async () => {
    const { alepha, dateTime } = await setup();
    const anHourAgo = dateTime.of(dateTime.now()).subtract(1, "hour").toDate();

    const html = renderToString(
      <AlephaContext value={alepha}>
        <TimeAgo value={anHourAgo} />
      </AlephaContext>,
    );

    // The server has no business guessing what "now" will be when this
    // hydrates. It renders the instant.
    expect(html).not.toContain("ago");
    expect(html).toContain(
      `${dateTime.of(anHourAgo).tz("UTC").format("lll")} UTC`,
    );
  });

  it("renders the server's datetime in UTC, never in the server's own zone", async () => {
    const { alepha, dateTime } = await setup();
    // 23:30 UTC is already the next day in Paris, the zone the specs run in:
    // a prerender made in one zone and hydrated in the other must still agree.
    const lateUtc = new Date("2026-11-29T23:30:00Z");

    const html = renderToString(
      <AlephaContext value={alepha}>
        <TimeAgo value={lateUtc} format="ll" />
      </AlephaContext>,
    );

    expect(html).toContain(">Nov 29, 2026 UTC<");
    expect(html).not.toContain(dateTime.of(lateUtc).format("ll"));
  });

  it("hydrates the server's HTML without a mismatch", async () => {
    const { alepha, dateTime } = await setup();
    const anHourAgo = dateTime.of(dateTime.now()).subtract(1, "hour").toDate();
    const tree = (
      <AlephaContext value={alepha}>
        <TimeAgo value={anHourAgo} />
      </AlephaContext>
    );
    const container = document.createElement("div");
    container.innerHTML = renderToString(tree);
    document.body.appendChild(container);
    const recoverable: unknown[] = [];

    const root = hydrateRoot(container, tree, {
      onRecoverableError: (error) => recoverable.push(error),
    });
    await act(async () => {});

    expect(recoverable).toEqual([]);
    expect(container.textContent).toMatch(/ago$/);
    root.unmount();
    container.remove();
  });

  it("carries the UTC datetime as its server title, the local one once mounted", async () => {
    const { alepha, dateTime } = await setup();
    const anHourAgo = dateTime.of(dateTime.now()).subtract(1, "hour").toDate();
    const exact = String(dateTime.of(anHourAgo).format("lll"));

    expect(
      renderToString(
        <AlephaContext value={alepha}>
          <TimeAgo value={anHourAgo} />
        </AlephaContext>,
      ),
    ).toContain(
      `title="${dateTime.of(anHourAgo).tz("UTC").format("lll")} UTC"`,
    );

    render(
      <AlephaContext value={alepha}>
        <TimeAgo value={anHourAgo} />
      </AlephaContext>,
    );
    expect(screen.getByTitle(exact)).toBeDefined();
  });

  it("reads as time ago once mounted", async () => {
    const { alepha, dateTime } = await setup();
    const anHourAgo = dateTime.of(dateTime.now()).subtract(1, "hour").toDate();

    render(
      <AlephaContext value={alepha}>
        <TimeAgo value={anHourAgo} />
      </AlephaContext>,
    );

    expect(screen.getByText(/ago$/)).toBeDefined();
  });

  it("puts the caller's className on the element that carries the title", async () => {
    const { alepha, dateTime } = await setup();
    const exact = String(dateTime.of(dateTime.now()).format("lll"));

    render(
      <AlephaContext value={alepha}>
        <TimeAgo value={dateTime.now()} className="text-muted-foreground" />
      </AlephaContext>,
    );

    // One element, not a class on a wrapper around a titled child: the sweep
    // collapsed the span that used to carry the class, so a caller that passes
    // one must get it on the thing it wraps.
    expect(screen.getByTitle(exact).className).toContain(
      "text-muted-foreground",
    );
  });

  it("reads in the compact form a narrow slot has room for", async () => {
    const { alepha, dateTime } = await setup();
    const ago = (amount: number, unit: "second" | "minute" | "hour" | "day") =>
      dateTime.of(dateTime.now()).subtract(amount, unit).toDate();

    const cases: Array<[Date, string]> = [
      [ago(20, "second"), "now"],
      [ago(5, "minute"), "5m"],
      [ago(23, "hour"), "23h"],
      [ago(3, "day"), "3d"],
      [ago(15, "day"), "2w"],
      [ago(400, "day"), "1y"],
    ];
    for (const [value, label] of cases) {
      const { unmount } = render(
        <AlephaContext value={alepha}>
          <TimeAgo value={value} compact />
        </AlephaContext>,
      );
      const exact = String(dateTime.of(value).format("lll"));
      expect(screen.getByTitle(exact).textContent).toBe(label);
      unmount();
    }
  });

  it("renders no text on the server in the compact form, only the exact title", async () => {
    const { alepha, dateTime } = await setup();
    const anHourAgo = dateTime.of(dateTime.now()).subtract(1, "hour").toDate();
    const utc = `${dateTime.of(anHourAgo).tz("UTC").format("lll")} UTC`;

    const html = renderToString(
      <AlephaContext value={alepha}>
        <TimeAgo value={anHourAgo} compact />
      </AlephaContext>,
    );

    expect(html).toContain(`title="${utc}"`);
    expect(html).not.toContain(`>${utc}<`);
  });

  it("ages once a minute while live, and stays put otherwise", async () => {
    const { alepha, dateTime } = await setup();
    const value = dateTime.now().toDate();

    render(
      <AlephaContext value={alepha}>
        <span data-testid="live">
          <TimeAgo value={value} compact live />
        </span>
        <span data-testid="still">
          <TimeAgo value={value} compact />
        </span>
      </AlephaContext>,
    );
    expect(screen.getByTestId("live").textContent).toBe("now");

    await act(async () => {
      await dateTime.travel(2, "minutes");
    });

    expect(screen.getByTestId("live").textContent).toBe("2m");
    expect(screen.getByTestId("still").textContent).toBe("now");
  });
});
