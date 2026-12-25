import { renderHook, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { $page, ReactRouter } from "alepha/react/router";
import type { ReactNode } from "react";
import { act, StrictMode, useLayoutEffect } from "react";
import { beforeEach, describe, it } from "vitest";

import { useForm, useFormQuerySync } from "../index.ts";

class App {
  list = $page({
    path: "/list",
    component: () => <div>list</div>,
  });
}

const setup = async () => {
  const alepha = Alepha.create().with(AlephaReact).with(App);
  await alepha.start();
  const router = alepha.inject(ReactRouter);

  const wrapper = ({ children }: { children: ReactNode }) => (
    <AlephaContext.Provider value={alepha}>{children}</AlephaContext.Provider>
  );

  const render = () =>
    renderHook(
      () => {
        const form = useForm({
          id: "filters",
          schema: z.object({ status: z.text().optional() }),
          handler: () => {},
        });
        useFormQuerySync(form, { keys: ["status"] });
        return form;
      },
      { wrapper },
    );

  return { alepha, router, render };
};

describe("useFormQuerySync", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    document.body.innerHTML = '<div id="root"></div>';
  });

  it("should write a form change to the URL", async ({ expect }) => {
    // `form:changed` carries a slash-prefixed path (`/status`) but the
    // listener filtered on the bare key name, so this direction never fired.
    const { router, render } = await setup();

    await act(async () => {
      await router.push("/list");
    });

    const { result } = render();

    await act(async () => {
      result.current.input.status.set("new");
    });

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("status")).toBe(
        "new",
      );
    });
  });

  it("should keep query params it does not own", async ({ expect }) => {
    // setQueryParams replaces the whole query string, so writing the watched
    // keys used to drop everything else the page had put there.
    const { router, render } = await setup();

    await act(async () => {
      await router.push("/list?tab=open");
    });

    const { result } = render();

    await act(async () => {
      result.current.input.status.set("new");
    });

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("status")).toBe(
        "new",
      );
    });

    expect(new URLSearchParams(window.location.search).get("tab")).toBe("open");
  });

  /**
   * An edit made in a layout effect: the form is on screen, and the hook has
   * not read the URL yet.
   */
  const editAtOnce = async (url: `/${string}`, value: string | undefined) => {
    const { alepha, router } = await setup();
    await act(async () => {
      await router.push(url);
    });
    const { result } = renderHook(
      () => {
        const form = useForm({
          id: "filters",
          schema: z.object({
            status: z.text().optional(),
            zone: z.text().optional(),
          }),
          handler: () => {},
        });
        useFormQuerySync(form, { keys: ["status", "zone"] });
        useLayoutEffect(() => {
          form.input.status.set(value);
        }, []);
        return form;
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <AlephaContext.Provider value={alepha}>
            {children}
          </AlephaContext.Provider>
        ),
      },
    );
    return result.current;
  };

  it("keeps an edit made before it first read the URL, and the URL's other keys", async ({
    expect,
  }) => {
    const form = await editAtOnce("/list?status=old&zone=ops&tab=open", "new");
    const query = () =>
      Object.fromEntries(new URLSearchParams(window.location.search));

    await waitFor(() => expect(query().status).toBe("new"));
    expect(query()).toEqual({ status: "new", zone: "ops", tab: "open" });
    expect(form.currentValues).toEqual({ status: "new", zone: "ops" });
  });

  it("reads the URL once under StrictMode, and keeps a default it lacks", async ({
    expect,
  }) => {
    const { alepha, router } = await setup();
    await act(async () => {
      await router.push("/list?tab=open");
    });
    const { result } = renderHook(
      () => {
        const form = useForm({
          id: "filters",
          schema: z.object({ status: z.text().optional() }),
          initialValues: { status: "new" },
          handler: () => {},
        });
        useFormQuerySync(form, { keys: ["status"] });
        return form;
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <StrictMode>
            <AlephaContext.Provider value={alepha}>
              {children}
            </AlephaContext.Provider>
          </StrictMode>
        ),
      },
    );

    await waitFor(() =>
      expect(window.location.search).toBe("?tab=open&status=new"),
    );
    expect(result.current.currentValues.status).toBe("new");
  });

  it("applies every key of the URL when setting one clears another", async ({
    expect,
  }) => {
    const { router, alepha } = await setup();
    await act(async () => {
      await router.push("/list?country=fr&city=paris");
    });
    const { result } = renderHook(
      () => {
        const form = useForm({
          id: "filters",
          schema: z.object({
            country: z.text().optional(),
            city: z.text().optional(),
          }),
          handler: () => {},
          onChange: (key) => {
            if (key === "country") form.input.city.set(undefined);
          },
        });
        useFormQuerySync(form, { keys: ["country", "city"] });
        return form;
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <AlephaContext.Provider value={alepha}>
            {children}
          </AlephaContext.Provider>
        ),
      },
    );

    expect(result.current.currentValues).toEqual({
      country: "fr",
      city: "paris",
    });
    expect(window.location.search).toBe("?country=fr&city=paris");
  });

  it("takes off the URL a key cleared before it first read it", async ({
    expect,
  }) => {
    const form = await editAtOnce("/list?status=old&zone=ops", undefined);
    const query = () =>
      Object.fromEntries(new URLSearchParams(window.location.search));

    await waitFor(() => expect(query()).toEqual({ zone: "ops" }));
    expect(form.currentValues.status).toBeUndefined();
  });
});
