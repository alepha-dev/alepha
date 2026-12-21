import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { I18n } from "../../services/I18n.ts";
import DiscussionComment from "./discussion/DiscussionComment.tsx";
import { ProjectAuthor } from "./ProjectAuthor.tsx";

const ADA = {
  id: "00000000-0000-4000-8000-000000000001",
  firstName: "Ada",
  lastName: "Lovelace",
  username: "ada",
};
const TRIAGER = { handle: "triager", name: "Triager", sprite: "triager" };
const JOB = "00000000-0000-4000-8000-0000000000aa";

/**
 * Who made a write (#Q5915): a person as before, or the bot that acted for
 * them, with whom it worked for and the way to its session.
 */
describe("ProjectAuthor", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (ui: ReactNode) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture({ slug: "acme" }));
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  it("draws a person with the user card, and a former member as text", async ({
    expect,
  }) => {
    await show(
      <>
        <ProjectAuthor name="Ada Lovelace" user={ADA} />
        <ProjectAuthor name="Former member" />
      </>,
    );
    fireEvent.click(screen.getByTestId("project-user-trigger"));
    const card = await screen.findByTestId("project-user-card");
    expect(card.textContent).toContain("@ada");
    expect(screen.getByText("Former member").closest("button")).toBeNull();
    expect(screen.queryByTestId("bot-author-trigger")).toBeNull();
  });

  it("heads a comment with the bot, its sprite and its badge, and an agent with the account", async ({
    expect,
  }) => {
    const at = "2026-12-21T10:00:00.000Z";
    await show(
      <ul>
        <DiscussionComment
          testId="signed"
          author="Ada Lovelace"
          user={ADA}
          agent={{ title: "x" }}
          bot={TRIAGER}
          at={at}
        />
        <DiscussionComment
          testId="agent"
          author="Ada Lovelace"
          user={ADA}
          agent={{}}
          at={at}
        />
      </ul>,
    );
    const signed = screen.getByTestId("signed");
    expect(signed.textContent).toContain("Triager");
    expect(signed.textContent).toContain("bot");
    expect(signed.textContent).not.toContain("agent");
    expect(signed.textContent).not.toContain("Ada");
    expect(signed.querySelector("[data-testid=bot-avatar]")).not.toBeNull();
    const agent = screen.getByTestId("agent");
    expect(agent.textContent).toContain("Ada Lovelace");
    expect(agent.textContent).toContain("agent");
    expect(agent.querySelector("[data-testid=bot-avatar]")).toBeNull();
  });

  it("draws a bot in the person's place, its card naming whom it worked for and linking its session", async ({
    expect,
  }) => {
    await show(
      <ProjectAuthor
        name="Ada Lovelace"
        user={ADA}
        bot={{ ...TRIAGER, jobId: JOB }}
      />,
    );
    const trigger = screen.getByTestId("bot-author-trigger");
    expect(trigger.textContent).toBe("Triager");
    fireEvent.click(trigger);
    const card = await screen.findByTestId("bot-author-card");
    expect(card.querySelector('[data-sprite="triager"]')).toBeTruthy();
    expect(screen.getByTestId("bot-author-card-for").textContent).toBe(
      "For Ada Lovelace",
    );
    expect(
      screen.getByTestId("bot-author-card-session").getAttribute("href"),
    ).toBe(`/acme/jobs/${JOB}`);
  });

  it("links nothing when the server answered no job", async ({ expect }) => {
    await show(<ProjectAuthor name="Ada Lovelace" bot={TRIAGER} />);
    fireEvent.click(screen.getByTestId("bot-author-trigger"));
    await screen.findByTestId("bot-author-card");
    expect(screen.queryByTestId("bot-author-card-session")).toBeNull();
  });
});
