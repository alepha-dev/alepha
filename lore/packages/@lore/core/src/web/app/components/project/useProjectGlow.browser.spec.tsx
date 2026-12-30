import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import type { ReactNode } from "react";
import { afterEach, describe, it } from "vitest";

import { ProjectIconColor } from "../../services/ProjectIconColor.ts";
import { projectAccentColor } from "../shared/projectMonogram.ts";
import { useProjectGlow } from "./useProjectGlow.ts";

const RED = [220, 40, 50, 255];
const WHITE = [255, 255, 255, 255];

/**
 * The icons by URL, since jsdom draws none; anything else fails to load.
 */
class FakeProjectIconColor extends ProjectIconColor {
  public readonly reads: string[] = [];
  protected override async pixels(src: string) {
    this.reads.push(src);
    if (src === "/api/public/files/red") return RED;
    if (src === "/api/public/files/white") return WHITE;
    throw new Error("404");
  }
}

describe("useProjectGlow", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const render = async (initial: { slug: string; icon?: string }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with({ provide: ProjectIconColor, use: FakeProjectIconColor });
    const colors = alepha.inject(FakeProjectIconColor);
    await alepha.start();
    const hook = renderHook((project) => useProjectGlow(project), {
      initialProps: initial,
      wrapper: (props: { children: ReactNode }) => (
        <AlephaContext.Provider value={alepha!}>
          {props.children}
        </AlephaContext.Provider>
      ),
    });
    return { colors, hook };
  };

  it("is the slug's colour without an icon, and reads none", async ({
    expect,
  }) => {
    const { colors, hook } = await render({ slug: "acme" });
    expect(hook.result.current).toBe(projectAccentColor("acme"));
    expect(colors.reads).toEqual([]);
  });

  it("is the icon's colour once read, the theme's until then, and read once per icon", async ({
    expect,
  }) => {
    const { colors, hook } = await render({ slug: "acme", icon: "red" });
    expect(hook.result.current).toBeUndefined();
    await waitFor(() => expect(hook.result.current).toBe("rgb(220 40 50)"));

    // Another project and back: its own colour at once, never the last one's.
    hook.rerender({ slug: "other" });
    expect(hook.result.current).toBe(projectAccentColor("other"));
    hook.rerender({ slug: "acme", icon: "red" });
    expect(hook.result.current).toBe("rgb(220 40 50)");
    expect(colors.reads).toEqual(["/api/public/files/red"]);
  });

  it("is the theme's colour for an icon with no colour, and for one that fails to load", async ({
    expect,
  }) => {
    const { colors, hook } = await render({ slug: "acme", icon: "red" });
    await waitFor(() => expect(hook.result.current).toBe("rgb(220 40 50)"));

    for (const icon of ["white", "gone"]) {
      hook.rerender({ slug: "acme", icon });
      expect(hook.result.current).toBeUndefined();
      await waitFor(() =>
        expect(colors.reads).toContain(`/api/public/files/${icon}`),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(hook.result.current).toBeUndefined();
    }
  });
});
