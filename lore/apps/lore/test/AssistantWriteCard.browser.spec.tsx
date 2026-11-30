import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n, userProjectsAtom } from "@lore/core/web";
import { fireEvent, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { describe, it } from "vitest";

import { assistantConfirmCard } from "@/web/assistant/assistantConfirmCard.ts";

/**
 * The confirmation card of a write that waits (#Q3210, #Q4611): the project
 * first, then every field the call sets, prose as markdown, and the two
 * answers.
 */
describe("the assistant's confirmation cards", () => {
  const mount = async (
    name: string,
    input: Record<string, unknown>,
    answers: { approve: () => void; deny: () => void },
    lang: "en" | "fr" = "en",
  ) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    alepha.store.set(userProjectsAtom, {
      projects: [
        { id: 7, title: "Acme", slug: "acme" },
        { id: 9, title: "Globex", slug: "globex" },
      ].map((it) => ({
        ...projectFixture(it),
        areaCount: 0,
        openQuestCount: 0,
        owner: true,
        lastActivityAt: "2026-01-01T00:00:00.000Z",
      })),
      totalCount: 2,
      ownedCount: 2,
      maxProjects: 50,
      canCreate: true,
    } as never);
    const Card = assistantConfirmCard;
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <Card
          pending={{ callId: "c1", name, input, kind: "confirm" }}
          onApprove={answers.approve}
          onDeny={answers.deny}
        />
      </AlephaContext.Provider>,
    );
    return view;
  };

  it("titles every write from its call: what it does, to what, and where (#Q4631)", async ({
    expect,
  }) => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ["epic_delete", { project: 7, number: 3 }, "Deletes epic 3"],
      ["quest_delete", { project: 7, shortId: 12 }, "Deletes quest 12"],
      [
        "release_publish",
        { project: 7, tag: "1.4.0" },
        "Publishes release 1.4.0",
      ],
      [
        "deploy_start",
        { project: 7, app: "web", env: "production", tag: "1.4.0" },
        "Deploys app web to production (build 1.4.0)",
      ],
      [
        "deploy_rollback",
        { project: 7, deployment: "0f3c2a1b-1111-4222-8333-444455556666" },
        "Rolls back to deploy 0f3c2a1b",
      ],
      [
        "stack_deploy",
        { project: 7, stack: "api", env: "staging" },
        "Deploys stack api to staging",
      ],
      [
        "stack_rollback",
        { project: 7, stack: "api", env: "production", revision: 4 },
        "Rolls back stack api in production to revision 4",
      ],
      [
        "workflow_run",
        { project: 7, workflow_id: 12, ref: "main" },
        "Runs workflow 12 on main",
      ],
      [
        "workflow_cancel",
        { project: 7, run_id: 99 },
        "Cancels workflow run 99",
      ],
      [
        "folio_row_delete",
        { project: 7, shortId: 5, rows: [3, 4] },
        "Deletes rows 3, 4 of folio 5",
      ],
      // No tag ships `latest`, and the card says so.
      [
        "deploy_start",
        { project: 7, app: "web", env: "production" },
        "Deploys app web to production (build latest)",
      ],
      // One app of a stack: the app first, then its stack.
      [
        "stack_deploy",
        { project: 7, stack: "api", env: "production", app: "web" },
        "Deploys app web of stack api to production (build latest)",
      ],
      [
        "prompt_run",
        { project: 7, name: "work-quest", host: "studio" },
        "Runs prompt work-quest on host studio",
      ],
      [
        "prompt_run",
        { project: 7, name: "work-quest" },
        "Runs prompt work-quest",
      ],
      // A verb the card does not know asks the generic question.
      ["epic_update", { project: 7, number: 3 }, "Run epic_update?"],
    ];
    for (const [name, input, title] of cases) {
      const view = await mount(name, input, {
        approve: () => {},
        deny: () => {},
      });
      expect(view.getByText(title), name).toBeTruthy();
      // The fields stay under the title: nothing is hidden.
      expect(view.getByTestId("assistant-confirm-project").textContent).toBe(
        "In Acme",
      );
      view.unmount();
    }
  });

  it("titles a call in French with French nouns, and shows no project row for a call that names none (#Q4631)", async ({
    expect,
  }) => {
    const french = await mount(
      "epic_delete",
      { project: 7, number: 3 },
      { approve: () => {}, deny: () => {} },
      "fr",
    );
    expect(french.getByText("Supprime l'épopée 3")).toBeTruthy();
    french.unmount();

    const view = await mount(
      "monitor_delete",
      { monitor_id: "0f3c2a1b-1111-4222-8333-444455556666" },
      { approve: () => {}, deny: () => {} },
    );
    expect(view.getByText("Deletes monitor 0f3c2a1b")).toBeTruthy();
    expect(view.queryByTestId("assistant-confirm-project")).toBeNull();
  });

  it("shows the project and every field, prose as markdown, and answers both ways", async ({
    expect,
  }) => {
    const answered: string[] = [];
    const view = await mount(
      "feedback_submit",
      {
        project: 7,
        title: "Exports drop dates",
        description: "Now with **bold** text.",
        as: "lore-ai",
      },
      {
        approve: () => answered.push("approve"),
        deny: () => answered.push("deny"),
      },
    );
    expect(view.getByTestId("assistant-confirm-project").textContent).toBe(
      "In Acme",
    );
    for (const field of ["title", "description"]) {
      expect(view.getByTestId(`assistant-confirm-field-${field}`)).toBeTruthy();
    }
    // Provenance the model passes is not something the member decides.
    expect(view.queryByTestId("assistant-confirm-field-as")).toBeNull();
    expect(
      view
        .getByTestId("assistant-confirm-field-description")
        .querySelector("strong")?.textContent,
    ).toBe("bold");

    fireEvent.click(view.getByRole("button", { name: "Approve" }));
    fireEvent.click(view.getByRole("button", { name: "Deny" }));
    expect(answered).toEqual(["approve", "deny"]);
  });

  it("caps a long feedback and scrolls it inside, with Approve and Deny outside the scroll (#Q4303)", async ({
    expect,
  }) => {
    const view = await mount(
      "feedback_submit",
      {
        project: 7,
        title: "A long one",
        description: Array.from(
          { length: 80 },
          (_, i) => `Paragraph ${i} of a long feedback.`,
        ).join("\n\n"),
      },
      { approve: () => {}, deny: () => {} },
    );

    // jsdom lays nothing out: the classes are what cap and scroll it.
    const body = view.getByTestId("assistant-confirm-body");
    expect(body.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["max-h-80", "overflow-y-auto"]),
    );
    expect(body.textContent).toContain("Paragraph 79");
    for (const name of ["Approve", "Deny"]) {
      expect(body.contains(view.getByRole("button", { name }))).toBe(false);
    }
  });

  it("names the project a feedback goes to, by its title, when it is another one (#Q3971)", async ({
    expect,
  }) => {
    const view = await mount(
      "feedback_submit",
      {
        project: 9,
        title: "Exports drop dates",
        description: "Seen while **reviewing** Acme.",
        as: "lore-ai",
      },
      { approve: () => {}, deny: () => {} },
    );
    expect(view.getByText("File this feedback?")).toBeTruthy();
    const target = view.getByTestId("assistant-confirm-project").textContent;
    expect(target).toContain("Globex");
    expect(target).toContain("not the project you are looking at");
    expect(
      view.getByTestId("assistant-confirm-field-title").textContent,
    ).toContain("Exports drop dates");
    expect(
      view
        .getByTestId("assistant-confirm-field-description")
        .querySelector("strong")?.textContent,
    ).toBe("reviewing");
  });
});
