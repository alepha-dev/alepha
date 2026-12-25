import { act, render } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { type ReactNode, useLayoutEffect } from "react";
import { beforeAll, describe, it } from "vitest";

import { Showcase } from "../Showcase.tsx";

describe("Showcase", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  const schema = z.object({ label: z.text() });

  /**
   * Types in a layout effect of the page's parent: after everything the page
   * does in its own commit, and before any passive effect.
   */
  const TypeAtOnce = (props: { type: () => void; children: ReactNode }) => {
    useLayoutEffect(() => {
      props.type();
    }, []);
    return props.children;
  };

  it("sends a knob changed right after the page is on screen to the preview", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();
    alepha.store.set("alepha.react.router.state", {
      url: new URL("http://localhost/blocks/button"),
      params: {},
      query: {},
      layers: [],
      meta: {},
    } as any);

    const type = () => {
      const input = document.querySelector<HTMLInputElement>(
        ".showcase-props input",
      )!;
      // React ignores a value written through its own tracked setter.
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "after");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };

    const ui = render(
      <AlephaContext.Provider value={alepha}>
        <TypeAtOnce type={type}>
          <Showcase
            id="blocks/button"
            title="Button"
            schema={schema}
            initialValues={{ label: "before" }}
          >
            {(values) => <output>{values.label}</output>}
          </Showcase>
        </TypeAtOnce>
      </AlephaContext.Provider>,
    );
    await act(async () => {});

    expect(ui.getByDisplayValue("after")).toBeDefined();
    expect(ui.getByRole("status").textContent).toBe("after");
  });
});
