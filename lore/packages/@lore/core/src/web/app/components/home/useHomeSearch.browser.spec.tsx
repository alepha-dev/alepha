import { act, renderHook, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, it } from "vitest";

import type { ProjectOverviewResource } from "../../../../api/schemas/projectResourceSchema.ts";
import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { useHomeSearch } from "./useHomeSearch.ts";

const calls: unknown[] = [];

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      searchAll: async (options: unknown) => {
        calls.push(options);
        const hit = (id: number, title: string) => ({
          kind: "quest",
          id: String(id),
          shortId: id,
          title,
        });
        return {
          projects: [
            { projectId: 1, hits: [hit(1, "The amber room")] },
            { projectId: 3, hits: [hit(3, "Amber lamp")] },
            { projectId: 4, hits: [hit(4, "Amber")] },
            { projectId: 5, hits: [hit(5, "More amber")] },
          ],
        };
      },
    });
  }
}

/**
 * Home's search asks once for every project (#Q6708), and keeps the order the
 * page had: the projects by last activity, an exact title first, then a
 * leading one.
 */
describe("useHomeSearch", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    calls.length = 0;
  });

  it("makes one call for all the projects and orders their groups", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact);
    await alepha.start();
    const wrapper = (props: { children: ReactNode }) => (
      <AlephaContext.Provider value={alepha}>
        {props.children}
      </AlephaContext.Provider>
    );
    // Most recently active first.
    const projects = [5, 1, 2, 3, 4].map(
      (id) =>
        ({
          ...projectFixture(),
          id,
          title: `Project ${id}`,
        }) as ProjectOverviewResource,
    );
    const { result } = renderHook(() => useHomeSearch(projects), { wrapper });

    act(() => result.current.update("amber"));
    await waitFor(() => expect(result.current.groups).toHaveLength(4));

    expect(calls).toEqual([{ query: { q: "amber", limit: 5 } }]);
    expect(result.current.groups.map((it) => it.project.id)).toEqual([
      4, 3, 5, 1,
    ]);
    await alepha.stop();
  });
});
