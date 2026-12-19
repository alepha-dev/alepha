import { Toaster } from "@alepha/ui";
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
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { QuestCommentResource } from "../../../../../api/schemas/questCommentResourceSchema.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import QuestDiscussionComposer from "./QuestDiscussionComposer.tsx";

const FILE_ID = "00000000-0000-4000-8000-0000000000f1";

class FakeLinkProvider extends LinkProvider {
  public uploads: string[] = [];
  public created: Array<Record<string, unknown>> = [];

  override client(): any {
    return virtualClientFake({
      uploadAttachment: async (input: { body: { file: File } }) => {
        this.uploads.push(input.body.file.name);
        return { fileId: FILE_ID, url: `/api/files/${FILE_ID}` };
      },
      createQuestComment: async (input: { body: Record<string, unknown> }) => {
        this.created.push(input.body);
        return {
          id: 99,
          questId: 12,
          body: typeof input.body.body === "string" ? input.body.body : "",
          attachments: (input.body.attachments as string[] | undefined) ?? [],
          createdAt: "2026-12-19T23:00:00.000Z",
        } as unknown as QuestCommentResource;
      },
    });
  }
}

const questFixture = (tags: string[] = []): QuestResource =>
  ({
    id: 12,
    projectId: 7,
    shortId: 42,
    title: "Quest title",
    status: "in_progress",
    tags,
  }) as unknown as QuestResource;

describe("QuestDiscussionComposer (#Q5719)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (tags: string[] = []) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, slug: "acme" }),
    );
    const posted: QuestCommentResource[] = [];
    let answered = 0;
    render(
      <AlephaContext.Provider value={alepha}>
        <Toaster />
        <QuestDiscussionComposer
          quest={questFixture(tags)}
          members={["ada", "bob"]}
          onPosted={(comment) => posted.push(comment)}
          onAnswered={() => {
            answered += 1;
          }}
        />
      </AlephaContext.Provider>,
    );
    return {
      links: alepha.inject(FakeLinkProvider),
      posted,
      answered: () => answered,
    };
  };

  it("uploads an attachment via ChatInput and posts an attachment-only comment", async ({
    expect,
  }) => {
    const { links, posted } = await mount();

    const fileInput = screen.getByTestId(
      "quest-comment-file",
    ) as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: {
        files: [new File(["data"], "trace.log", { type: "text/plain" })],
      },
    });

    await waitFor(() => expect(links.uploads).toEqual(["trace.log"]));
    expect(screen.getByText("trace.log")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(links.created).toEqual([{ body: "", attachments: [FILE_ID] }]),
    );
    expect(posted).toHaveLength(1);
  });

  it("renders Answer in toolbarStart on needs-answer quests and posts with answer: true", async ({
    expect,
  }) => {
    const { links, answered } = await mount(["needs-answer"]);

    const answerBtn = screen.getByRole("button", { name: "Answer" });
    expect((answerBtn as HTMLButtonElement).disabled).toBe(true);

    const input = screen.getByTestId("discussion-composer-input");
    fireEvent.change(input, { target: { value: "Go with option B." } });
    expect((answerBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(answerBtn);
    await waitFor(() =>
      expect(links.created).toEqual([
        { body: "Go with option B.", answer: true },
      ]),
    );
    expect(answered()).toBe(1);
  });
});
