import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { currentUserAtom } from "alepha/security";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { I18n } from "../../services/I18n.ts";
import DiscussionComment from "./discussion/DiscussionComment.tsx";
import { ProjectUserCard } from "./ProjectUserCard.tsx";
import { ProjectUserChip } from "./ProjectUserChip.tsx";

const ADA = {
  id: "00000000-0000-4000-8000-000000000001",
  firstName: "Ada",
  lastName: "Lovelace",
  username: "ada",
  email: "ada@example.app",
  rank: "Admin",
  joinedAt: "2026-03-14T10:00:00.000Z",
};

/**
 * Standard clickable user profile card (`ProjectUserCard`) and its avatar chip
 * (`ProjectUserChip`) + `DiscussionComment` integration (#Q3829, #Q5616).
 */
describe("ProjectUserChip & ProjectUserCard", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (ui: ReactNode, options: { me?: string } = {}) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    if (options.me) {
      alepha.store.set(currentUserAtom, { id: options.me } as any);
    }
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  it("is a focusable avatar whose name says the whole card", async ({
    expect,
  }) => {
    await show(<ProjectUserChip user={ADA} />);

    const chip = screen.getByRole("button", {
      name: "Ada Lovelace, @ada, Admin",
    });
    expect(chip.tagName).toBe("BUTTON");
    expect(chip.textContent).toContain("AL");
  });

  it("opens the card on click with name, username, rank, email, joined date and detail, stopping row click propagation", async ({
    expect,
  }) => {
    let rowClicked = false;
    await show(
      <div
        role="row"
        tabIndex={0}
        onClick={() => {
          rowClicked = true;
        }}
        onKeyDown={() => {}}
      >
        <ProjectUserChip user={ADA} detail="Assigned 2 days ago" />
      </div>,
    );

    fireEvent.click(screen.getByTestId("project-user-chip"));
    expect(rowClicked).toBe(false);

    const card = await screen.findByTestId("project-user-card");
    fireEvent.click(card);
    expect(rowClicked).toBe(false);
    expect(card.textContent).toContain("Ada Lovelace");
    expect(card.textContent).toContain("@ada");
    expect(card.textContent).toContain("Admin");
    expect(card.textContent).toContain("ada@example.app");
    expect(card.textContent).toMatch(/Joined\s+Mar 14, 2026/);
    expect(card.textContent).toContain("Assigned 2 days ago");

    const name = screen.getByTestId("project-user-card-name");
    const rank = screen.getByTestId("project-user-card-rank");
    expect(name.className).toContain("font-semibold");
    expect(rank.textContent).toBe("Admin");
    expect(rank.parentElement).toBe(name.parentElement);
    expect(screen.getByTestId("project-user-card-handle").textContent).toBe(
      "@ada",
    );
    expect(screen.getByTestId("project-user-card-email").textContent).toBe(
      "ada@example.app",
    );
    const detail = screen.getByTestId("project-user-card-detail");
    expect(detail.className).toContain("text-[11px]");
    expect(detail.className).toContain("text-muted-foreground");
  });

  it("opens for the signed-in user (me) with a You badge", async ({
    expect,
  }) => {
    await show(
      <ProjectUserCard user={ADA}>
        <span>Ada Lovelace</span>
      </ProjectUserCard>,
      { me: ADA.id },
    );

    fireEvent.click(screen.getByTestId("project-user-trigger"));
    const card = await screen.findByTestId("project-user-card");
    expect(card.textContent).toContain("Ada Lovelace");
    expect(screen.getByTestId("project-user-card-you").textContent).toBe("You");
  });

  it("draws the fallback as text when there is nobody to show", async ({
    expect,
  }) => {
    await show(<ProjectUserChip fallback="System" />);

    expect(screen.queryByTestId("project-user-chip")).toBeNull();
    expect(screen.getByText("System")).toBeTruthy();
  });

  it("wires DiscussionComment author name to ProjectUserCard when user is provided", async ({
    expect,
  }) => {
    await show(
      <ul>
        <DiscussionComment
          author="Ada Lovelace"
          user={ADA}
          at="2026-12-18T10:00:00.000Z"
        >
          Hello world
        </DiscussionComment>
        <DiscussionComment author="Former member" at="2026-12-18T10:00:00.000Z">
          Old note
        </DiscussionComment>
      </ul>,
    );

    const trigger = screen.getByTestId("project-user-trigger");
    expect(trigger.textContent).toBe("Ada Lovelace");
    fireEvent.click(trigger);

    const card = await screen.findByTestId("project-user-card");
    expect(card.textContent).toContain("@ada");
    expect(screen.getByText("Former member").closest("button")).toBeNull();
  });
});
