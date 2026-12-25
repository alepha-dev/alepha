import { act, render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { type FormModel, useForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { type ReactNode, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, describe, expect, it } from "vitest";

import { AutoForm } from "../AutoForm.tsx";

/**
 * A refusal that lands once the form is on screen and before its passive
 * effects ran still leads the person to the field at fault (#Q6351).
 */
describe("AutoForm, an error at once", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  let model: FormModel<any>;

  const Probe = () => {
    const form = useForm({
      schema: z.object({
        title: z.text({ minLength: 3 }),
        address: z.object({ city: z.text() }),
        people: z.array(z.object({ name: z.text() })),
      }),
      initialValues: {
        title: "no",
        address: { city: "Paris" },
        people: [{ name: "Ada" }, { name: "Grace" }],
      },
      handler: () => {},
    });
    model = form;
    return (
      <AutoForm
        form={form}
        fields={{
          address: { objectProps: { defaultExpanded: false } },
          people: { arrayProps: { defaultExpanded: false } },
        }}
      />
    );
  };

  /**
   * Acts in a layout effect of the form's parent: after everything the form
   * does in its own commit, and before any passive effect.
   */
  const AtOnce = (props: { run: () => void; children: ReactNode }) => {
    useLayoutEffect(() => {
      props.run();
    }, []);
    return props.children;
  };

  const page = async (run: () => void) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    return (
      <AlephaContext.Provider value={alepha}>
        <AtOnce run={run}>
          <Probe />
        </AtOnce>
      </AlephaContext.Provider>
    );
  };

  it("opens the collapsed group that holds it", async () => {
    const ui = render(
      await page(() =>
        model.setErrors([{ path: "/address/city", message: "Unknown city" }]),
      ),
    );
    expect(ui.queryByDisplayValue("Paris")).not.toBeNull();
    // The list has no error: it stays as it was.
    expect(ui.queryByDisplayValue("Ada")).toBeNull();
  });

  it("opens the collapsed list that holds it, on its item", async () => {
    const ui = render(
      await page(() =>
        model.setErrors([{ path: "/people/1/name", message: "Taken" }]),
      ),
    );
    expect(ui.queryByDisplayValue("Grace")).not.toBeNull();
    expect(ui.queryByDisplayValue("Paris")).toBeNull();
  });

  it("brings the first invalid field into view after a submit", async () => {
    // Without `act`, which runs the passive effects before the submit is
    // refused: a browser runs them after the paint, and the refusal, a few
    // microtasks later, comes first.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      root.render(await page(() => void model.submit()));
      await waitFor(() => {
        const invalid = container.querySelector('[aria-invalid="true"]');
        expect(invalid).not.toBeNull();
        expect(document.activeElement).toBe(invalid);
      });
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = before;
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
