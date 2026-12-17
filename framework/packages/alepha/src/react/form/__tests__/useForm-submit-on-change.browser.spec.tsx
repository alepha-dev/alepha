import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { useFieldValue, useForm, useFormState } from "alepha/react/form";
import { afterEach, describe, it } from "vitest";

const pickerSchema = z.object({
  status: z.text(),
});

describe("useForm submitOnChange", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (opts: {
    initial?: string;
    handler: (values: { status: string }) => unknown;
    beforeSubmit?: (values: { status: string }) => boolean | Promise<boolean>;
    onChange?: (key: string, value: unknown) => void;
  }) => {
    alepha = Alepha.create().with(AlephaLogger).with(AlephaReact);
    await alepha.start();

    const Probe = () => {
      const form = useForm({
        schema: pickerSchema,
        initialValues: { status: opts.initial ?? "open" },
        submitOnChange: true,
        beforeSubmit: opts.beforeSubmit,
        handler: opts.handler,
        onChange: opts.onChange,
      });
      const [status, setStatus] = useFieldValue(form.input.status);
      const { loading } = useFormState(form, ["loading"]);

      return (
        <div>
          <span data-testid="value">{String(status ?? "")}</span>
          <span data-testid="loading">{String(loading)}</span>
          <button
            type="button"
            data-testid="pick-closed"
            onClick={() => setStatus("closed")}
          >
            Closed
          </button>
          <button
            type="button"
            data-testid="pick-archived"
            onClick={() => setStatus("archived")}
          >
            Archived
          </button>
          <button
            type="button"
            data-testid="pick-open"
            onClick={() => setStatus("open")}
          >
            Open
          </button>
        </div>
      );
    };

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <Probe />
      </AlephaContext.Provider>,
    );
    return { alepha, view };
  };

  it("submits on change, exposes loading while in flight, and ignores concurrent edits", async ({
    expect,
  }) => {
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await mount({
      handler: async (values) => {
        calls.push(values.status);
        await gate;
      },
    });

    // Writing the value the field already holds does not submit.
    fireEvent.click(screen.getByTestId("pick-open"));
    expect(calls).toEqual([]);

    fireEvent.click(screen.getByTestId("pick-closed"));
    await waitFor(() => expect(calls).toEqual(["closed"]));
    await waitFor(() =>
      expect(screen.getByTestId("loading").textContent).toBe("true"),
    );
    expect(screen.getByTestId("value").textContent).toBe("closed");

    // A second edit while in flight is locked out and must not overwrite or submit.
    fireEvent.click(screen.getByTestId("pick-archived"));
    expect(calls).toEqual(["closed"]);
    expect(screen.getByTestId("value").textContent).toBe("closed");

    release();
    await waitFor(() =>
      expect(screen.getByTestId("loading").textContent).toBe("false"),
    );
    expect(screen.getByTestId("value").textContent).toBe("closed");
  });

  it("emits an unhandled react:action:error and rolls back without re-firing on failure", async ({
    expect,
  }) => {
    const calls: string[] = [];
    const changes: Array<[string, unknown]> = [];
    let failOn = "closed";

    const { alepha: app } = await mount({
      handler: async (values) => {
        calls.push(values.status);
        if (values.status === failOn) {
          throw new Error("Permission denied");
        }
      },
      onChange: (key, value) => {
        changes.push([key, value]);
      },
    });

    const errors: Array<{ message: string; handled: boolean }> = [];
    app.events.on("react:action:error", (event) => {
      errors.push({
        message: event.error.message,
        handled: event.handled === true,
      });
    });

    fireEvent.click(screen.getByTestId("pick-closed"));

    await waitFor(() =>
      expect(errors).toEqual([
        { message: "Permission denied", handled: false },
      ]),
    );
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("open"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("loading").textContent).toBe("false"),
    );
    // Rollback must never re-trigger `handler` or `onChange`.
    expect(calls).toEqual(["closed"]);
    expect(changes).toEqual([["status", "closed"]]);

    // Succeed once (`open -> closed`), then fail (`closed -> archived`):
    // rollback lands on `closed`, not the original `open`.
    failOn = "archived";
    fireEvent.click(screen.getByTestId("pick-closed"));
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("closed"),
    );
    await waitFor(() => expect(calls).toEqual(["closed", "closed"]));

    fireEvent.click(screen.getByTestId("pick-archived"));
    await waitFor(() => expect(errors).toHaveLength(2));
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("closed"),
    );
    expect(calls).toEqual(["closed", "closed", "archived"]);
  });

  it("rolls back without calling handler or emitting an error when beforeSubmit returns false", async ({
    expect,
  }) => {
    const calls: string[] = [];
    const { alepha: app } = await mount({
      beforeSubmit: () => false,
      handler: (values) => {
        calls.push(values.status);
      },
    });

    const errors: Error[] = [];
    app.events.on("react:action:error", (event) => {
      errors.push(event.error);
    });

    fireEvent.click(screen.getByTestId("pick-closed"));

    await waitFor(() =>
      expect(screen.getByTestId("loading").textContent).toBe("false"),
    );
    expect(screen.getByTestId("value").textContent).toBe("open");
    expect(calls).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("restores the newer baseline instead of a stale pre-edit snapshot when initialValues updates mid-flight", async ({
    expect,
  }) => {
    alepha = Alepha.create().with(AlephaLogger).with(AlephaReact);
    await alepha.start();

    let rejectSave!: (error: Error) => void;
    const Probe = (props: { status: string }) => {
      const form = useForm({
        schema: pickerSchema,
        initialValues: { status: props.status },
        submitOnChange: true,
        handler: async () => {
          await new Promise<void>((_resolve, reject) => {
            rejectSave = reject;
          });
        },
      });
      const [status, setStatus] = useFieldValue(form.input.status);
      const { loading } = useFormState(form, ["loading"]);
      return (
        <div>
          <span data-testid="value">{String(status ?? "")}</span>
          <span data-testid="loading">{String(loading)}</span>
          <button
            type="button"
            data-testid="pick-closed"
            onClick={() => setStatus("closed")}
          >
            Closed
          </button>
        </div>
      );
    };

    const { rerender } = render(
      <AlephaContext.Provider value={alepha}>
        <Probe status="open" />
      </AlephaContext.Provider>,
    );

    fireEvent.click(screen.getByTestId("pick-closed"));
    await waitFor(() =>
      expect(screen.getByTestId("loading").textContent).toBe("true"),
    );

    // Background refresh updates server baseline from "open" -> "archived" while save is in flight.
    rerender(
      <AlephaContext.Provider value={alepha}>
        <Probe status="archived" />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("value").textContent).toBe("archived"),
    );

    // In-flight save rejects; rollback must keep "archived", not revert to stale "open".
    rejectSave(new Error("Stale version"));
    await waitFor(() =>
      expect(screen.getByTestId("loading").textContent).toBe("false"),
    );
    expect(screen.getByTestId("value").textContent).toBe("archived");
  });
});
