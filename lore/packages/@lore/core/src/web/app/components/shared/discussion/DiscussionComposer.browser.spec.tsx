import { Toaster } from "@alepha/ui";
import { virtualClientFake } from "@lore/core/testing";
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
import { useState } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { I18n } from "../../../services/I18n.ts";
import DiscussionComposer from "./DiscussionComposer.tsx";

class FakeLinkProvider extends LinkProvider {
  public searches: Array<{ projectId: number; q: string }> = [];

  override client(): any {
    return virtualClientFake({
      search: async (input: {
        params: { projectId: number };
        query: { q: string };
      }) => {
        this.searches.push({
          projectId: input.params.projectId,
          q: input.query.q,
        });
        return {
          hits: [
            { kind: "quest", shortId: 42, title: "Fix login redirect" },
            { kind: "folio", shortId: 7, title: "Architecture note" },
          ],
        };
      },
    });
  }
}

interface HarnessProps {
  projectId?: number;
  members?: string[];
  onSubmit: (value: string) => void;
  onFiles?: (files: File[]) => void;
  hint?: string;
  toolbarLabel?: string;
}

const Harness = (props: HarnessProps) => {
  const [value, setValue] = useState("");
  return (
    <DiscussionComposer
      projectId={props.projectId}
      members={props.members}
      value={value}
      onChange={setValue}
      onSubmit={() => {
        props.onSubmit(value);
        setValue("");
      }}
      busy={false}
      placeholder="Write a comment"
      submitLabel="Comment"
      onFiles={props.onFiles}
      hint={props.hint}
      toolbarStart={
        props.toolbarLabel ? (
          <button type="button">{props.toolbarLabel}</button>
        ) : undefined
      }
    />
  );
};

describe("DiscussionComposer (#Q5719)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (props: HarnessProps) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <Toaster />
        <Harness {...props} />
      </AlephaContext.Provider>,
    );
    return alepha.inject(FakeLinkProvider);
  };

  it("uses ChatInput with @ mentions, # references, file uploads, toolbarStart, and hint", async ({
    expect,
  }) => {
    const submitted: string[] = [];
    const uploaded: File[][] = [];
    const links = await mount({
      projectId: 7,
      members: ["ada", "bob"],
      onSubmit: (value) => submitted.push(value),
      onFiles: (files) => uploaded.push(files),
      hint: "Visible to project members",
      toolbarLabel: "Answer",
    });

    const input = screen.getByTestId(
      "discussion-composer-input",
    ) as HTMLTextAreaElement;
    expect(screen.getByText("Visible to project members")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Answer" })).toBeTruthy();
    expect(screen.getByTestId("discussion-composer-add")).toBeTruthy();

    // @ mention picker
    fireEvent.change(input, {
      target: { value: "Hi @a", selectionStart: 5 },
    });
    const mentionPopup = await screen.findByTestId(
      "discussion-composer-mentions",
    );
    expect(mentionPopup.textContent).toContain("@ada");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("Hi @ada ");

    // # reference search
    fireEvent.change(input, {
      target: { value: "Hi @ada #Q42", selectionStart: 12 },
    });
    const refPopup = await screen.findByTestId(
      "discussion-composer-references",
    );
    expect(refPopup.textContent).toContain("#Q42");
    expect(refPopup.textContent).toContain("Fix login redirect");
    expect(links.searches).toEqual([{ projectId: 7, q: "#Q42" }]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("Hi @ada #Q42 ");

    // File input upload
    const fileInput = screen.getByTestId(
      "discussion-composer-file",
    ) as HTMLInputElement;
    const sample = new File(["hello"], "notes.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [sample] } });
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]![0]!.name).toBe("notes.txt");

    // Submit via send button
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(submitted).toEqual(["Hi @ada #Q42 "]));
  });

  it("hides attach and # reference search when onFiles and projectId are omitted", async ({
    expect,
  }) => {
    await mount({ onSubmit: () => {} });

    expect(screen.queryByTestId("discussion-composer-add")).toBeNull();
    const input = screen.getByTestId("discussion-composer-input");
    fireEvent.change(input, { target: { value: "#Q1", selectionStart: 3 } });
    expect(screen.queryByTestId("discussion-composer-references")).toBeNull();
  });
});
