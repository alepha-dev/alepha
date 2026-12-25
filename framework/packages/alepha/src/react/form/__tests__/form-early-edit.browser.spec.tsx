import { act, render } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import {
  type ReactNode,
  Suspense,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { describe, it } from "vitest";

import {
  type FormModel,
  useFieldValue,
  useForm,
  useFormState,
  useFormValues,
} from "../index.ts";

/**
 * The form hooks hear every edit made while the form is mounted (#Q6349):
 * one the browser delivers once the form is on screen and before its passive
 * effects ran, and one made while a `<Suspense>` hides it.
 */
describe("an edit the form hooks could miss", () => {
  let model: FormModel<any>;
  let sending: Promise<void> | undefined;

  const Widget = (props: { version?: number }) => {
    const form = useForm(
      {
        schema: z.object({ title: z.string() }),
        initialValues: { title: `before ${props.version ?? 0}` },
        handler: async () => sending,
      },
      [props.version],
    );
    model = form;
    const values = useFormValues(form);
    const { dirty, loading } = useFormState(form, ["dirty", "loading"]);
    const [title, setTitle] = useFieldValue(form.input.title);
    return (
      <div>
        <button type="button" onClick={() => setTitle("after")}>
          edit
        </button>
        <span data-testid="field">{title}</span>
        <span data-testid="values">{values.title}</span>
        <span data-testid="dirty">{dirty ? "dirty" : "clean"}</span>
        <span data-testid="loading">{loading ? "loading" : "idle"}</span>
      </div>
    );
  };

  /**
   * Clicks in a layout effect of the widget's parent: after everything the
   * widget does in its own commit, and before any passive effect.
   */
  const ClickAtOnce = (props: { on: number; children: ReactNode }) => {
    const root = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      if (props.on > 0) root.current?.querySelector("button")?.click();
    }, [props.on]);
    return <div ref={root}>{props.children}</div>;
  };

  const mount = async (ui: ReactNode) => {
    const alepha = Alepha.create().with(AlephaLogger);
    await alepha.start();
    const wrap = (node: ReactNode) => (
      <AlephaContext.Provider value={alepha}>{node}</AlephaContext.Provider>
    );
    const view = render(wrap(ui));
    return {
      alepha,
      rerender: (node: ReactNode) => view.rerender(wrap(node)),
      unmount: view.unmount,
      shown: () =>
        ["field", "values", "dirty", "loading"].map(
          (id) => view.getByTestId(id).textContent,
        ),
    };
  };

  it("is heard right after the form is on screen", async ({ expect }) => {
    const view = await mount(
      <ClickAtOnce on={1}>
        <Widget />
      </ClickAtOnce>,
    );
    expect(view.shown()).toEqual(["after", "after", "dirty", "idle"]);
  });

  it("is heard right after the form was rebuilt", async ({ expect }) => {
    const view = await mount(
      <ClickAtOnce on={0}>
        <Widget version={0} />
      </ClickAtOnce>,
    );
    expect(view.shown()).toEqual(["before 0", "before 0", "clean", "idle"]);

    view.rerender(
      <ClickAtOnce on={1}>
        <Widget version={1} />
      </ClickAtOnce>,
    );
    expect(view.shown()).toEqual(["after", "after", "dirty", "idle"]);
  });

  it("is heard while a Suspense hides the form, and so is the end of a submit", async ({
    expect,
  }) => {
    let finish = () => {};
    let suspend = (_: Promise<void>) => {};
    const Late = () => {
      const [pending, setPending] = useState<Promise<void>>();
      suspend = setPending;
      if (pending) use(pending);
      return null;
    };
    const view = await mount(
      <Suspense fallback="wait">
        <Widget />
        <Late />
      </Suspense>,
    );
    let release = () => {};
    sending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let submitted: Promise<void> = Promise.resolve();
    await act(async () => {
      submitted = model.submit();
    });
    expect(view.shown().at(-1)).toBe("loading");

    await act(async () => {
      suspend(
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
    });
    await act(async () => {
      finish();
      await submitted;
      model.input.title.set("after");
    });
    await act(async () => release());

    expect(view.shown()).toEqual(["after", "after", "dirty", "idle"]);
  });

  it("is no longer listened to once the form is unmounted", async ({
    expect,
  }) => {
    const view = await mount(<Widget />);
    const listeners = () =>
      (view.alepha.events as any).events["form:changed"].normal.length;
    expect(listeners()).toBeGreaterThan(0);
    view.unmount();
    expect(listeners()).toBe(0);
  });
});
