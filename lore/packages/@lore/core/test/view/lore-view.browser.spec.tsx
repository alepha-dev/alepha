import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, it, vi } from "vitest";

import { FakeViewHost } from "../../src/testing/view.ts";
import {
  AskFirstButton,
  isWebAddress,
  LoreView,
  OpenInLore,
  useLoreRead,
  useViewNow,
} from "../../src/view/index.ts";

interface Lamp {
  name: string;
  status: "burning" | "resting" | "out";
}

const reads: string[] = [];

/**
 * The smallest view the base can carry: it takes a lamp's id from the tool's
 * result, and reads the lamp itself.
 */
const LampView = () => {
  const read = useLoreRead<{ id: string }, Lamp>({
    read: (call, result) => call<Lamp>("lamp_get", { id: result.id }),
    pace: (lamp) =>
      lamp.status === "burning"
        ? 10_000
        : lamp.status === "resting"
          ? "rests"
          : "over",
  });
  return (
    <LoreView read={read}>
      {(lamp) => (
        <p>
          {lamp.name} is {lamp.status}
        </p>
      )}
    </LoreView>
  );
};

/**
 * Lore's lamp, as it is now.
 */
let lamp: Lamp;

const setup = async (view = <LampView />) => {
  const host = new FakeViewHost((name) => {
    reads.push(name);
    return lamp;
  });
  await open(host, view);
  return host;
};

const open = async (host: FakeViewHost, view = <LampView />) => {
  cleanup();
  await act(async () => {
    await host.open();
    render(view);
  });
};

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  // alepha-allow no-vi-mock: a view has no container, so no DateTimeProvider to travel
  vi.useFakeTimers({ now: new Date("2027-01-01T10:00:00.000Z") });
  reads.length = 0;
  lamp = { name: "Amber", status: "burning" };
});

afterEach(() => {
  cleanup();
  FakeViewHost.show();
  vi.useRealTimers();
});

describe("a Lore view", () => {
  it("shows loading and calls nothing until the tool's result is in", async ({
    expect,
  }) => {
    const host = await setup();
    expect(screen.getByRole("status")).toBeTruthy();
    await wait(60_000);
    expect(reads).toEqual([]);

    await act(() => host.result({ id: "a" }));
    expect(screen.getByText("Amber is burning")).toBeTruthy();
    expect(host.calls).toEqual([{ name: "lamp_get", args: { id: "a" } }]);
  });

  it("shows today's data when it is opened again from its stored result", async ({
    expect,
  }) => {
    const host = await setup();
    await act(() => host.result({ id: "a", name: "Amber", status: "burning" }));
    expect(screen.getByText("Amber is burning")).toBeTruthy();

    lamp = { name: "Amber", status: "out" };
    await open(host);
    expect(screen.getByText("Amber is out")).toBeTruthy();
    expect(host.calls).toHaveLength(2);
  });

  it("reads at its pace until it is over", async ({ expect }) => {
    const host = await setup();
    await act(() => host.result({ id: "a" }));
    await wait(9_999);
    expect(reads).toHaveLength(1);
    await wait(1);
    expect(reads).toHaveLength(2);

    lamp = { name: "Amber", status: "out" };
    await wait(10_000);
    expect(screen.getByText("Amber is out")).toBeTruthy();
    expect(reads).toHaveLength(3);

    await wait(3_600_000);
    await act(async () => {
      FakeViewHost.hide();
      FakeViewHost.show();
    });
    expect(reads).toHaveLength(3);
  });

  it("stops while the document is hidden, and reads at once when it is visible again", async ({
    expect,
  }) => {
    const host = await setup();
    await act(() => host.result({ id: "a" }));
    await act(async () => FakeViewHost.hide());
    await wait(3_600_000);
    expect(reads).toHaveLength(1);

    await act(async () => FakeViewHost.show());
    expect(reads).toHaveLength(2);
    await wait(10_000);
    expect(reads).toHaveLength(3);
  });

  it("at rest, reads only when the document becomes visible again", async ({
    expect,
  }) => {
    lamp = { name: "Amber", status: "resting" };
    const host = await setup();
    await act(() => host.result({ id: "a" }));
    await wait(3_600_000);
    expect(reads).toHaveLength(1);

    await act(async () => {
      FakeViewHost.hide();
      FakeViewHost.show();
    });
    expect(reads).toHaveLength(2);
  });

  it("never has two reads going at once", async ({ expect }) => {
    const answers: Array<(value: Lamp) => void> = [];
    const host = new FakeViewHost(
      () => new Promise<Lamp>((resolve) => answers.push(resolve)),
    );
    await open(host);
    await act(() => host.result({ id: "a" }));
    await wait(60_000);
    await act(async () => {
      FakeViewHost.hide();
      FakeViewHost.show();
    });
    expect(host.calls).toHaveLength(1);

    await act(async () => answers[0](lamp));
    await wait(10_000);
    expect(host.calls).toHaveLength(2);
  });

  it("shows Lore's sentence for a call Lore refused, and calls nothing", async ({
    expect,
  }) => {
    const host = await setup();
    await act(() => host.refuse("You may not light this lamp"));
    expect(screen.getByText("You may not light this lamp")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    await wait(60_000);
    expect(reads).toEqual([]);
  });

  it("says so when the call was cancelled, and calls nothing", async ({
    expect,
  }) => {
    const host = await setup();
    await act(() => host.cancel("the person stopped it"));
    expect(screen.getByText(/the person stopped it/)).toBeTruthy();
    await wait(60_000);
    expect(reads).toEqual([]);
  });

  it("offers Try again when the first read fails", async ({ expect }) => {
    let sentence: string | undefined = "Lamp not found";
    const host = new FakeViewHost(() => {
      if (sentence) throw new Error(sentence);
      return lamp;
    });
    await open(host);
    await act(() => host.result({ id: "a" }));
    expect(screen.getByText("Lamp not found")).toBeTruthy();
    await wait(60_000);
    expect(host.calls).toHaveLength(1);

    sentence = undefined;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(screen.getByText("Amber is burning")).toBeTruthy();
  });

  it("says Lore was not reached when the host got no answer or no sentence", async ({
    expect,
  }) => {
    const host = await setup();
    host.down = true;
    await act(() => host.result({ id: "a" }));
    expect(screen.getByText("Lore was not reached.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("keeps what is on screen when a refresh fails, says when it was read, and goes on", async ({
    expect,
  }) => {
    const host = await setup();
    await act(() => host.result({ id: "a" }));
    host.down = true;
    await wait(10_000);
    expect(screen.getByText("Amber is burning")).toBeTruthy();
    const readAt = new Date("2027-01-01T10:00:00.000Z").toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(screen.getByText(new RegExp(`Read at ${readAt}`))).toBeTruthy();

    host.down = false;
    lamp = { name: "Amber", status: "out" };
    await wait(10_000);
    expect(screen.getByText("Amber is out")).toBeTruthy();
    expect(screen.queryByText(/Read at/)).toBeNull();
  });
});

describe("Open in Lore", () => {
  it("opens the address through the host", async ({ expect }) => {
    const host = await setup(
      <OpenInLore url="https://lore.example.app/acme/jobs/1" />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open in Lore" }));
    });
    expect(host.links).toEqual(["https://lore.example.app/acme/jobs/1"]);
    expect(screen.queryByText(/lore\.example\.app/)).toBeNull();
  });

  it("shows the address as text when the host refused to open it", async ({
    expect,
  }) => {
    const host = await setup(
      <OpenInLore url="https://lore.example.app/acme/jobs/1" />,
    );
    host.refuses = true;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open in Lore" }));
    });
    expect(
      screen.getByText("https://lore.example.app/acme/jobs/1"),
    ).toBeTruthy();
  });

  it("is absent without a full web address", async ({ expect }) => {
    await setup(<OpenInLore url="/acme/jobs/1" />);
    expect(screen.queryByRole("button")).toBeNull();
    await setup(<OpenInLore />);
    expect(screen.queryByRole("button")).toBeNull();

    expect(isWebAddress("http://localhost:3303/a")).toBe(true);
    expect(isWebAddress("javascript:alert(1)")).toBe(false);
    expect(isWebAddress("//example.app")).toBe(false);
  });
});

describe("a button that asks first", () => {
  it("does nothing on the first click, and acts on the second", async ({
    expect,
  }) => {
    let stopped = 0;
    await setup(
      <AskFirstButton
        label="Stop"
        question="Stop this job?"
        confirmLabel="Stop it"
        cancelLabel="Keep it"
        onConfirm={async () => {
          stopped += 1;
        }}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    });
    expect(stopped).toBe(0);
    expect(screen.getByText("Stop this job?")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    });
    expect(stopped).toBe(0);
    expect(screen.queryByText("Stop this job?")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop it" }));
    });
    expect(stopped).toBe(1);
    expect(screen.queryByText("Stop this job?")).toBeNull();
  });
});

describe("the clock of a view", () => {
  const Clock = (props: { runs: boolean }) => {
    const now = useViewNow(props.runs);
    return <p>{new Date(now).toISOString().slice(11, 19)}</p>;
  };

  it("goes on each second while it runs, and stands still otherwise", async ({
    expect,
  }) => {
    await setup(<Clock runs />);
    await wait(3_000);
    expect(screen.getByText("10:00:03")).toBeTruthy();

    await setup(<Clock runs={false} />);
    await wait(3_000);
    expect(screen.getByText("10:00:03")).toBeTruthy();
  });
});
