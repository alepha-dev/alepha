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

import { assistantConfirmCards } from "@/web/assistant/assistantConfirmCards.ts";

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
  ) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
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
    const Card = assistantConfirmCards[name];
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

  it("has a card for the one write that waits and has its own card: a feedback (#Q4611)", ({
    expect,
  }) => {
    // The other writes run at once; a delete, a publish and a prompt's run
    // wait on `AiChat`'s own card.
    expect(Object.keys(assistantConfirmCards)).toEqual(["feedback_submit"]);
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
