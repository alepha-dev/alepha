import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import {
  ElementReferenceRegistry,
  type ElementReferenceKind,
  type ElementReferenceRows,
} from "../../../registries/ElementReferenceRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import ReferenceRows, { type ReferenceItem } from "./ReferenceRows.tsx";

const JOB = "0193f000-0000-7000-8000-000000000001";

describe("ReferenceRows (#Q5992)", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    items: ReferenceItem[],
    options: {
      quests?: Partial<ElementReferenceRows>;
      jobs?: () => Promise<unknown[]>;
      onReferenceClick?: (href: string) => boolean;
    } = {},
  ) => {
    const asked: number[][] = [];
    const jobReads: unknown[] = [];
    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return {
          listProjectJobs: async (config: unknown) => {
            jobReads.push(config);
            return { items: (await options.jobs?.()) ?? [] };
          },
        };
      }
    }
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    const registry = alepha.inject(ElementReferenceRegistry);
    const kind = (
      name: string,
      path: string,
      hooks: Partial<ElementReferenceKind>,
    ): ElementReferenceKind => ({
      kind: name,
      order: 1,
      brokenKey: "",
      href: (slug, ref) => `/${slug}/${path}/${ref.number}`,
      match: () => undefined,
      preview: () => null,
      useReferences: () => ({ refs: [] }),
      ...hooks,
    });
    registry.register(
      kind("quest", "quests", {
        useRows: (_projectId, numbers) => {
          asked.push([...numbers]);
          return {
            loading: false,
            rows: [
              {
                number: 12,
                title: "Fix the cart",
                progress: { completed: 2, total: 3 },
                state: { label: "In progress", tone: "active" },
              },
              {
                number: 7,
                title: "Ship it",
                progress: { completed: 0, total: 0 },
                state: { label: "Completed", tone: "done" },
              },
            ],
            ...options.quests,
          };
        },
      }),
    );
    registry.register(
      kind("folio", "folios", {
        useReferences: (_element, content) => ({
          refs: content.includes("#F4") ? [{ number: 4, title: "Notes" }] : [],
        }),
      }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <ReferenceRows
          items={items}
          projectId={1}
          projectSlug="acme"
          onReferenceClick={options.onReferenceClick}
        />
      </AlephaContext.Provider>,
    );
    return {
      asked,
      jobReads,
      rows: () => screen.getAllByTestId("reference-row"),
    };
  };

  it("shows the reference, the title, what is done and the status, the whole row a link", async ({
    expect,
  }) => {
    const { rows, asked } = await mount([
      { kind: "quest", id: "12" },
      { kind: "quest", id: "7" },
    ]);
    const [first, second] = rows();
    expect(first.getAttribute("href")).toBe("/acme/quests/12");
    expect(first.textContent).toBe("#Q12Fix the cart2/3In progress");
    expect(within(first).getByTestId("reference-row-state").dataset.tone).toBe(
      "active",
    );
    // Nothing to count is not "0/0".
    expect(second.textContent).toBe("#Q7Ship itCompleted");
    // Each row reads the whole list's numbers, so they share one call.
    expect(new Set(asked.map((it) => it.join()))).toEqual(new Set(["12,7"]));
  });

  it("names a folio's kind where a status would stand", async ({ expect }) => {
    const { rows } = await mount([{ kind: "folio", id: "4" }]);
    expect(rows()[0].textContent).toBe("#F4NotesFolio");
    expect(rows()[0].getAttribute("href")).toBe("/acme/folios/4");
  });

  it("keeps the number of an item that does not exist, with no link", async ({
    expect,
  }) => {
    const { rows } = await mount([
      { kind: "quest", id: "99" },
      { kind: "epic", id: "3" },
    ]);
    expect(rows().map((it) => it.textContent)).toEqual([
      "#Q99Not found",
      "#E3Not found",
    ]);
    expect(rows()[0].hasAttribute("href")).toBe(false);
  });

  it("does not call an item missing while it loads, nor when the read failed", async ({
    expect,
  }) => {
    const loading = await mount([{ kind: "quest", id: "12" }], {
      quests: { rows: [], loading: true },
    });
    expect(loading.rows()[0].textContent).toBe("#Q12Loading…");
    cleanup();
    await alepha?.stop();
    const failed = await mount([{ kind: "quest", id: "12" }], {
      quests: { rows: [], failed: true },
    });
    expect(failed.rows()[0].textContent).toBe("#Q12");
  });

  it("reads every job of the list in one call", async ({ expect }) => {
    const other = JOB.replace(/1$/, "2");
    const { rows, jobReads } = await mount(
      [
        { kind: "job", id: JOB },
        { kind: "job", id: other },
      ],
      {
        jobs: async () => [
          {
            id: JOB,
            kind: "agent",
            status: "timed_out",
            prompt: "work-quest",
            args: [{ name: "quest", type: "quest", value: "12" }],
            steps: { unit: "objective", done: 1, total: 4, quests: [] },
          },
        ],
      },
    );
    await waitFor(() =>
      expect(rows()[0].textContent).toBe(
        "job 0193f000work-quest · 121/4timed out",
      ),
    );
    expect(rows()[0].getAttribute("href")).toBe(`/acme/jobs/${JOB}`);
    expect(rows()[1].textContent).toBe("job 0193f000Not found");
    expect(jobReads).toEqual([
      {
        params: { projectId: 1 },
        query: { ids: `${JOB},${other}`, brief: true, limit: 2 },
      },
    ]);
  });

  it("offers a plain click to the inspector, and leaves the others to the link", async ({
    expect,
  }) => {
    const clicks: string[] = [];
    const { rows } = await mount([{ kind: "quest", id: "12" }], {
      onReferenceClick: (href) => {
        clicks.push(href);
        return true;
      },
    });
    const plain = createEvent.click(rows()[0], { button: 0 });
    fireEvent(rows()[0], plain);
    expect(plain.defaultPrevented).toBe(true);
    const newTab = createEvent.click(rows()[0], { button: 0, metaKey: true });
    fireEvent(rows()[0], newTab);
    expect(newTab.defaultPrevented).toBe(false);
    expect(clicks).toEqual(["/acme/quests/12"]);
  });
});
