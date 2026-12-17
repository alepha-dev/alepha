import { act, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { useEffect } from "react";
import { toast } from "sonner";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { Toaster } from "../Toaster.tsx";
import {
  type OptimisticWrite,
  useOptimisticWrite,
} from "../useOptimisticWrite.ts";

describe("useOptimisticWrite", () => {
  let alepha: Alepha | undefined;
  let optimistic: OptimisticWrite | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    act(() => {
      toast.dismiss();
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await alepha?.stop();
    alepha = undefined;
    optimistic = undefined;
  });

  const Probe = (props: { onReady: (value: OptimisticWrite) => void }) => {
    const value = useOptimisticWrite();
    useEffect(() => props.onReady(value), [value]);
    return null;
  };

  const mount = async () => {
    alepha = Alepha.create().with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <Toaster visibleToasts={20} />
        <Probe
          onReady={(value) => {
            optimistic = value;
          }}
        />
      </AlephaContext.Provider>,
    );
    await waitFor(() => expect(optimistic).toBeDefined());
  };

  it("applies immediately, commits, settles, calls onCommitted, and toasts message", async () => {
    await mount();
    const events: string[] = [];

    let ok = false;
    await act(async () => {
      ok = await optimistic!.run({
        message: "Item archived (optimistic spec)",
        apply: () => {
          events.push("apply");
          return {
            rollback: () => events.push("rollback"),
            settle: () => events.push("settle"),
          };
        },
        commit: async () => {
          events.push("commit");
        },
        onCommitted: () => {
          events.push("onCommitted");
        },
      });
    });

    expect(ok).toBe(true);
    expect(events).toEqual(["apply", "commit", "settle", "onCommitted"]);
    await waitFor(() =>
      expect(
        [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")].some(
          (node) =>
            node.textContent?.includes("Item archived (optimistic spec)"),
        ),
      ).toBe(true),
    );
  });

  it("rolls back a function or handle apply and emits react:action:error on failure", async () => {
    await mount();
    const reported: string[] = [];
    alepha!.events.on("react:action:error", (event) => {
      reported.push(event.error.message);
    });

    let screenState = "before";
    let committed = false;

    let ok = true;
    await act(async () => {
      ok = await optimistic!.run({
        message: "Should not toast",
        apply: () => {
          screenState = "after";
          return () => {
            screenState = "before";
          };
        },
        commit: async () => {
          throw new Error("optimistic write failed");
        },
        onCommitted: () => {
          committed = true;
        },
      });
    });

    expect(ok).toBe(false);
    expect(screenState).toBe("before");
    expect(committed).toBe(false);
    expect(reported).toEqual(["optimistic write failed"]);
  });
});
