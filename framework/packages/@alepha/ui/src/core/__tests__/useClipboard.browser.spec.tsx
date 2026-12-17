import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { toast } from "sonner";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { CopyButton } from "../CopyButton.tsx";
import { Toaster } from "../Toaster.tsx";
import { useClipboard } from "../useClipboard.ts";

describe("useClipboard & CopyButton", () => {
  let alepha: Alepha | undefined;
  let written: string[] = [];
  let failWith: Error | undefined;
  const originalClipboard = navigator.clipboard;

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    written = [];
    failWith = undefined;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (failWith) throw failWith;
          written.push(text);
        },
      },
    });
  });

  afterEach(async () => {
    act(() => {
      toast.dismiss();
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: originalClipboard,
    });
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (node: React.ReactNode) => {
    alepha = Alepha.create().with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>
        <Toaster visibleToasts={20} />
        {node}
      </AlephaContext.Provider>,
    );
  };

  it("tracks per-key copied state and resets after timeout without leaking on unmount", async () => {
    const MultiRow = () => {
      const { copy, copied, copiedKey } = useClipboard({ timeout: 60 });
      return (
        <div>
          <span data-testid="copied">{String(copied)}</span>
          <span data-testid="copied-key">{copiedKey ?? "none"}</span>
          <button
            type="button"
            onClick={() => void copy("val-a", { key: "a" })}
          >
            Copy A
          </button>
          <button
            type="button"
            onClick={() => void copy("val-b", { key: "b" })}
          >
            Copy B
          </button>
        </div>
      );
    };

    const view = await mount(<MultiRow />);
    fireEvent.click(screen.getByRole("button", { name: "Copy A" }));

    await waitFor(() => {
      expect(screen.getByTestId("copied").textContent).toBe("true");
      expect(screen.getByTestId("copied-key").textContent).toBe("a");
    });
    expect(written).toEqual(["val-a"]);

    fireEvent.click(screen.getByRole("button", { name: "Copy B" }));
    await waitFor(() =>
      expect(screen.getByTestId("copied-key").textContent).toBe("b"),
    );

    await waitFor(() => {
      expect(screen.getByTestId("copied").textContent).toBe("false");
      expect(screen.getByTestId("copied-key").textContent).toBe("none");
    });

    // Unmounting while a timer is pending must not throw or leak.
    fireEvent.click(screen.getByRole("button", { name: "Copy A" }));
    await waitFor(() =>
      expect(screen.getByTestId("copied").textContent).toBe("true"),
    );
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 90));
  });

  it("never rejects on clipboard failure and only toasts when errorMessage is opted in", async () => {
    failWith = new Error("Clipboard denied");
    let silentResult: boolean | undefined;
    let noisyResult: boolean | undefined;

    const Probe = () => {
      const silent = useClipboard();
      const noisy = useClipboard({ errorMessage: "Copy failed (spec)" });
      return (
        <div>
          <button
            type="button"
            onClick={async () => {
              silentResult = await silent.copy("secret");
            }}
          >
            Silent
          </button>
          <button
            type="button"
            onClick={async () => {
              noisyResult = await noisy.copy("secret");
            }}
          >
            Noisy
          </button>
        </div>
      );
    };

    await mount(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "Silent" }));
    await waitFor(() => expect(silentResult).toBe(false));
    expect(
      [...document.querySelectorAll("[data-sonner-toast]")].some((el) =>
        el.textContent?.includes("Copy failed (spec)"),
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Noisy" }));
    await waitFor(() => expect(noisyResult).toBe(false));
    await waitFor(() =>
      expect(
        [...document.querySelectorAll("[data-sonner-toast]")].some((el) =>
          el.textContent?.includes("Copy failed (spec)"),
        ),
      ).toBe(true),
    );
  });

  it("CopyButton toggles label and icon after clipboard write resolves", async () => {
    await mount(
      <CopyButton
        value="hello-world"
        timeout={80}
        copiedMessage="Copied! (spec)"
      />,
    );

    const button = screen.getByRole("button", { name: "Copy" });
    fireEvent.click(button);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy(),
    );
    expect(written).toEqual(["hello-world"]);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy(),
    );
  });
});
