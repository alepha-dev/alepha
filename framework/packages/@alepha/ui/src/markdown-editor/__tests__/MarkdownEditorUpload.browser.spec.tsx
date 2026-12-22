import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import type { MarkdownEditorControls } from "../createEditorControls.ts";
import MarkdownEditorInner from "../MarkdownEditorInner.client.tsx";

/**
 * What a file handed to the editor becomes in its text.
 */
describe("MarkdownEditor upload", () => {
  const mount = (uploadAnyFile?: boolean) => {
    const uploaded: string[] = [];
    let value = "";
    let controls: MarkdownEditorControls | undefined;
    const { container } = render(
      <AlephaContext.Provider value={Alepha.create().with(AlephaLogger)}>
        <DialogProvider>
          <MarkdownEditorInner
            value=""
            mode="edit"
            uploadAnyFile={uploadAnyFile}
            onChange={(next) => {
              value = next;
            }}
            imageUploadHandler={async (file) => {
              uploaded.push(file.name);
              return { markdown: `![[${file.name}]]` };
            }}
            onViewReady={(_, next) => {
              controls = next;
            }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const drop = (...files: File[]) =>
      fireEvent.drop(container.querySelector(".cm-content")!, {
        dataTransfer: { files, getData: () => "" },
      });
    return { uploaded, drop, value: () => value, controls: () => controls };
  };

  const image = new File(["x"], "graph.png", { type: "image/png" });
  const pdf = new File(["x"], "manual.pdf", { type: "application/pdf" });

  it("takes images only by default", async () => {
    const editor = mount();
    editor.drop(pdf, image);
    await waitFor(() => expect(editor.value()).toContain("![[graph.png]]"));
    expect(editor.uploaded).toEqual(["graph.png"]);
  });

  it("takes every file, in order, when asked to", async () => {
    const editor = mount(true);
    editor.drop(pdf, image);
    await waitFor(() => expect(editor.value()).toContain("![[graph.png]]"));
    expect(editor.uploaded).toEqual(["manual.pdf", "graph.png"]);
    expect(editor.value().indexOf("manual.pdf")).toBeLessThan(
      editor.value().indexOf("graph.png"),
    );
  });

  it("adds a file and starts a reference from its controls", async () => {
    const editor = mount();
    await act(async () => {
      await editor.controls()!.addFile(pdf);
    });
    expect(editor.value()).toContain("![[manual.pdf]]");
    act(() => editor.controls()!.insertAndComplete("[[#"));
    expect(editor.value()).toContain("[[#");
  });
});
