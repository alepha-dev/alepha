import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import QuestDiscussion from "./QuestDiscussion.tsx";

class FakeLinkProvider extends LinkProvider {
  public created: Array<{ questId: number; body: unknown }> = [];

  override client(): any {
    return virtualClientFake({
      listQuestComments: async () => [],
      getProjectUsers: async () => [],
      createQuestComment: async (input: {
        params: { id: number };
        body: { body: string };
      }) => {
        this.created.push({ questId: input.params.id, body: input.body });
        return {
          id: 99,
          questId: input.params.id,
          body: input.body.body,
          attachments: [],
          createdAt: "2026-12-19T23:00:00.000Z",
        };
      },
    });
  }
}

/**
 * The quest page is reused from one quest to the next, so its composer has to
 * belong to one quest.
 */
describe("QuestDiscussion", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("posts on the quest it was written on when the page moves on before the choice (#Q6140)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    const app = alepha;
    await app.start();
    await app.inject(I18nProvider).setLang("en");
    app.store.set(currentProjectAtom, projectFixture({ id: 7, slug: "acme" }));
    const page = (id: number) => (
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <QuestDiscussion
            quest={
              {
                id,
                projectId: 7,
                shortId: id,
                title: `Quest ${id}`,
                status: "todo",
                tags: ["needs-answer"],
                history: [],
                updatedAt: "2026-12-19T22:00:00.000Z",
              } as unknown as QuestResource
            }
          />
        </DialogProvider>
      </AlephaContext.Provider>
    );
    const input = () =>
      screen.getByTestId("discussion-composer-input") as HTMLTextAreaElement;

    const view = render(page(12));
    fireEvent.change(input(), { target: { value: "Go with option B." } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await screen.findByRole("alertdialog");
    view.rerender(page(13));
    expect(input().value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Remove the tag" }));

    await waitFor(() =>
      expect(app.inject(FakeLinkProvider).created).toEqual([
        { questId: 12, body: { body: "Go with option B.", answer: true } },
      ]),
    );
  });
});
