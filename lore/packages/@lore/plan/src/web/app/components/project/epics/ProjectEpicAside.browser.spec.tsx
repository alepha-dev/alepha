import { HOST_JOB_CHANGED } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n, MemberFeedHub } from "@lore/core/web";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import type { EpicResource } from "../../../../../api/schemas/epicResourceSchema.ts";
import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import ProjectEpicAside from "./ProjectEpicAside.tsx";

/**
 * What each test's client answers, by action name.
 */
let actions: Record<string, unknown> = {};
class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake(actions);
  }
}

const title =
  "Static files carry the app's headers on every host, the compiled binary included";

const anEpic = {
  id: 1,
  projectId: 1,
  number: 49,
  title,
  status: "completed",
  createdAt: "2026-09-10T10:00:00.000Z",
  updatedAt: "2026-09-14T10:00:00.000Z",
  progress: { completed: 6, inProgress: 0, shelved: 0, total: 6 },
} as unknown as EpicResource;

/**
 * Feedback #P2801 (#Q5888): the epic's number, name and status sit above the
 * card as one header, and the name still wraps in full (#Q2352).
 */
describe("ProjectEpicAside", () => {
  const mount = async (
    lang: "en" | "fr",
    epic: EpicResource = anEpic,
    project: Parameters<typeof projectFixture>[0] = {},
  ) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(MemberFeedHub)
      .with(PlanI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    alepha.store.set(currentReleasesAtom, []);
    alepha.store.set(currentProjectAtom, projectFixture(project));

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <ProjectEpicAside epic={epic} quests={null} onChange={() => {}} />
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("epic-aside-status");
    return { alepha, view };
  };

  const header = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-slot="detail-aside-header"]');

  it("names the epic above the card: number, muted dash, name in full, then its status", async ({
    expect,
  }) => {
    const { alepha, view } = await mount("en");

    const line = header(view.container)?.querySelector("p");
    expect(line?.textContent).toBe(`#E49 - ${title}`);
    expect(line?.className).not.toContain("truncate");
    expect(line?.className).not.toContain("line-clamp");
    expect(line?.querySelector(".text-muted-foreground")?.textContent).toBe(
      " - ",
    );
    expect(header(view.container)?.textContent).toMatch(/Completed$/);

    // Said once: none of the three is a row of the card any more.
    const labels = [...view.container.querySelectorAll("dt")].map(
      (dt) => dt.textContent,
    );
    expect(labels).not.toContain("ID");
    expect(labels).not.toContain("Name");
    expect(labels).not.toContain("Status");

    await alepha.stop();
  });

  it("says when the epic was created, then last updated, in one cell (#Q6813)", async ({
    expect,
  }) => {
    const { alepha, view } = await mount("en");
    const labels = [...view.container.querySelectorAll("dt")].map(
      (dt) => dt.textContent,
    );
    expect(labels).toContain("Timeline");
    expect(labels).not.toContain("Created");
    expect(labels).not.toContain("Last activity");

    const lines = [...view.getByTestId("epic-timeline").children];
    expect(
      lines.map((line) => [
        line.querySelector('[role="img"]')?.getAttribute("aria-label"),
        line.querySelector("[title]")?.getAttribute("title")?.split(" 2026")[0],
      ]),
    ).toEqual([
      ["Created", "Sep 10,"],
      ["Last activity", "Sep 14,"],
    ]);
    for (const line of lines) expect(line.textContent).toMatch(/ago$/);

    await alepha.stop();
  });

  it("copies the epic's reference from the header", async ({ expect }) => {
    const written: string[] = [];
    const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    try {
      const { alepha } = await mount("en");
      const button = screen.getByRole("button", { name: "Copy #E49" });
      // Said on hover, not only to a screen reader (#Q6809).
      const tooltip = () =>
        document.querySelector('[data-slot="tooltip-content"]')?.textContent;
      fireEvent.pointerEnter(button, { pointerType: "mouse" });
      fireEvent.mouseEnter(button);
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      fireEvent.mouseMove(button);
      await waitFor(() => expect(tooltip()).toBe("Copy #E49"), {
        timeout: 1_500,
      });
      fireEvent.click(button);
      await waitFor(() => expect(written).toEqual(["#E49"]));
      await waitFor(() => expect(tooltip()).toBe("Copied"));
      await alepha.stop();
    } finally {
      if (before) Object.defineProperty(navigator, "clipboard", before);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  describe("the Job row (#Q5888)", () => {
    const jobId = "7c1e8a52-0000-4000-8000-000000000001";
    const worked = { ...anEpic, agentWorkJobId: jobId } as EpicResource;
    const withPrompts = { slug: "crm", capabilities: ["plan", "prompts"] };

    const mountJob = async (
      status: string | undefined,
      epic: EpicResource = worked,
      project: Record<string, unknown> = withPrompts,
    ) => {
      const asked: string[] = [];
      actions = {
        getJob: async (request: { params: { jobId: string } }) => {
          asked.push(request.params.jobId);
          if (!status) throw new AlephaError("No such job");
          return { id: request.params.jobId, status };
        },
      };
      const out = await mount(
        "en",
        epic,
        project as Parameters<typeof projectFixture>[0],
      );
      return { ...out, asked };
    };

    afterEach(() => {
      actions = {};
    });

    it("links the job that works the epic, and says how it stands", async ({
      expect,
    }) => {
      for (const [status, label] of [
        ["queued", "Queued"],
        ["running", "Running"],
        ["succeeded", "Ended"],
      ]) {
        const { alepha, view } = await mountJob(status);
        const link = await view.findByTestId("epic-aside-job");
        expect(link.getAttribute("href")).toBe(`/crm/jobs/${jobId}`);
        expect(link.textContent).toBe("Job 7c1e8a52");
        expect(link.parentElement?.textContent).toBe(`Job 7c1e8a52${label}`);
        view.unmount();
        await alepha.stop();
      }
    });

    it("follows the job's status frames, and no other job's", async ({
      expect,
    }) => {
      const { alepha, view, asked } = await mountJob("running");
      const row = () => view.getByTestId("epic-aside-job").parentElement;
      await view.findByTestId("epic-aside-job");
      const read = actions.getJob as (request: unknown) => Promise<object>;
      actions.getJob = async (request: unknown) => ({
        ...(await read(request)),
        status: "succeeded",
      });
      const hub = alepha.inject(MemberFeedHub);
      const frame = (id: string) =>
        act(async () =>
          hub.publish({
            kind: HOST_JOB_CHANGED,
            data: { projectId: 1, jobId: id, status: "succeeded" },
          }),
        );
      await frame("00000000-0000-4000-8000-000000000099");
      expect(asked).toHaveLength(1);
      await frame(jobId);
      await waitFor(() => expect(row()?.textContent).toContain("Ended"));
      expect(asked).toHaveLength(2);
      view.unmount();
      await alepha.stop();
    });

    it("has no row, and asks nothing, without a job or without the Prompts capability", async ({
      expect,
    }) => {
      const none = await mountJob("running", anEpic);
      expect(none.view.queryByTestId("epic-aside-job")).toBeNull();
      expect(none.asked).toEqual([]);
      none.view.unmount();
      await none.alepha.stop();

      const off = await mountJob("running", worked, {
        slug: "crm",
        capabilities: ["plan"],
      });
      expect(off.view.queryByTestId("epic-aside-job")).toBeNull();
      expect(off.asked).toEqual([]);
      await off.alepha.stop();
    });

    it("has no row once the job is gone", async ({ expect }) => {
      const { alepha, view, asked } = await mountJob(undefined);
      await waitFor(() => expect(asked).toEqual([jobId]));
      expect(view.queryByTestId("epic-aside-job")).toBeNull();
      await alepha.stop();
    });
  });

  it("links the epic's pull requests by their url (#Q3707)", async ({
    expect,
  }) => {
    const url = "https://github.com/acme/crm/pull/118";
    const { alepha, view } = await mount("en", {
      ...anEpic,
      pullRequests: [
        {
          url,
          number: 118,
          at: "2026-09-14T10:00:00.000Z",
          by: "00000000-0000-4000-8000-000000000001",
        },
      ],
    });

    const labels = [...view.container.querySelectorAll("dt")].map(
      (dt) => dt.textContent,
    );
    expect(labels).toContain("Pull requests");
    expect(
      view.container.querySelector<HTMLAnchorElement>(`a[href="${url}"]`)
        ?.textContent,
    ).toBe("#118");

    await alepha.stop();
  });

  it("lists a completed epic's past pull requests as plain links (#E246)", async ({
    expect,
  }) => {
    const pr = (number: number, title: string, at: string) => ({
      url: `https://github.com/acme/crm/pull/${number}`,
      number,
      title,
      at,
      by: "00000000-0000-4000-8000-000000000001",
    });
    const pullRequests = [
      pr(34, "3D views: IsoScene", "2026-09-12T10:00:00.000Z"),
      pr(37, "Land: 3D views", "2026-09-14T10:00:00.000Z"),
    ];
    const done = await mount("en", { ...anEpic, pullRequests });
    const links = [
      ...done.view.container.querySelectorAll<HTMLAnchorElement>(
        'a[href^="https://github.com/acme/crm/pull/"]',
      ),
    ];
    expect(links.map((link) => link.textContent)).toEqual(["#34", "#37"]);
    expect(links[0]?.title).toBe("3D views: IsoScene");
    await done.alepha.stop();
  });

  it("shows no past pull request while the epic is open (#E246)", async ({
    expect,
  }) => {
    const pullRequests = [
      {
        url: "https://github.com/acme/crm/pull/34",
        number: 34,
        at: "2026-09-12T10:00:00.000Z",
        by: "00000000-0000-4000-8000-000000000001",
      },
    ];
    const open = await mount("en", {
      ...anEpic,
      status: "in_progress",
      pullRequests,
    });
    expect(
      open.view.container.querySelector('a[href^="https://github.com/"]'),
    ).toBeNull();
    await open.alepha.stop();
  });

  it("has no pull request row before one is recorded", async ({ expect }) => {
    const { alepha, view } = await mount("en");

    const labels = [...view.container.querySelectorAll("dt")].map(
      (dt) => dt.textContent,
    );
    expect(labels).not.toContain("Pull requests");

    await alepha.stop();
  });

  it("names the copy button in French too", async ({ expect }) => {
    const { alepha } = await mount("fr");
    expect(screen.getByRole("button", { name: "Copier #E49" })).toBeTruthy();
    await alepha.stop();
  });
});
