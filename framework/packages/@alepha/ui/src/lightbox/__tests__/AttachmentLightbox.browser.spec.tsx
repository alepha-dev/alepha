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
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import {
  AttachmentLightbox,
  type PreviewableAttachment,
} from "../AttachmentLightbox.tsx";
import { attachmentPreview } from "../attachmentPreview.ts";

const ITEMS: PreviewableAttachment[] = [
  { fileId: "a", name: "first.png", mimeType: "image/png" },
  { fileId: "b", name: "second.png", mimeType: "image/png" },
  { fileId: "c", name: "page.html", mimeType: "text/html" },
  { fileId: "d", name: "clip.mp4", mimeType: "video/mp4" },
];

describe("AttachmentLightbox", () => {
  let alepha: Alepha | undefined;
  const realFetch = globalThis.fetch;

  beforeAll(() => {
    setupJsdomMocks();
  });
  afterEach(async () => {
    cleanup();
    globalThis.fetch = realFetch;
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (openId: string | null) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    await alepha.start();
    const app = alepha;
    const view = (id: string | null) => (
      <AlephaContext.Provider value={app}>
        <AttachmentLightbox items={ITEMS} openId={id} onOpenChange={() => {}} />
      </AlephaContext.Provider>
    );
    const ui = render(view(openId));
    return { rerender: (id: string | null) => ui.rerender(view(id)) };
  };

  const toggle = () => screen.getByTestId("attachment-maximize");
  const dialog = () =>
    document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
  const image = () => dialog().querySelector("img") as HTMLImageElement;

  it("maximizes to the viewport, and the image loses its 70vh cap", async ({
    expect,
  }) => {
    await show("a");
    await waitFor(() => expect(toggle()).toBeTruthy());
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(toggle().getAttribute("aria-label")).toBe("Maximize");
    expect(dialog().hasAttribute("data-maximized")).toBe(false);
    expect(image().className).toContain("max-h-[70vh]");

    fireEvent.click(toggle());

    await waitFor(() =>
      expect(dialog().hasAttribute("data-maximized")).toBe(true),
    );
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(toggle().getAttribute("aria-label")).toBe("Restore size");
    expect(dialog().className).toContain("h-[calc(100dvh-2rem)]");
    expect(image().className).not.toContain("max-h-[70vh]");
    expect(image().className).toContain("h-full");

    fireEvent.click(toggle());
    await waitFor(() =>
      expect(dialog().hasAttribute("data-maximized")).toBe(false),
    );
  });

  it("stays maximized while paging, and the HTML frame fills the dialog", async ({
    expect,
  }) => {
    globalThis.fetch = Object.assign(
      async () =>
        new Response("<p>hello</p>", {
          headers: { "content-type": "text/html" },
        }),
      { preconnect: realFetch.preconnect },
    );
    await show("a");
    await waitFor(() => expect(toggle()).toBeTruthy());
    fireEvent.click(toggle());

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(screen.getByText("second.png")).toBeTruthy());
    expect(dialog().hasAttribute("data-maximized")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const frame = await screen.findByTestId("attachment-html-preview");
    expect(dialog().hasAttribute("data-maximized")).toBe(true);
    expect(frame.className).toContain("h-full");
    expect(frame.className).not.toContain("h-[70vh]");

    fireEvent.click(screen.getByRole("radio", { name: "Code" }));
    const text = await screen.findByTestId("attachment-text-preview");
    await waitFor(() => expect(text.querySelector("pre")).toBeTruthy());
    expect(text.className).toContain("[&_pre]:h-full");
    expect(text.className).not.toContain("[&_pre]:max-h-[70vh]");
  });

  it("forgets the choice once the viewer closes", async ({ expect }) => {
    const ui = await show("a");
    await waitFor(() => expect(toggle()).toBeTruthy());
    fireEvent.click(toggle());
    await waitFor(() =>
      expect(dialog().hasAttribute("data-maximized")).toBe(true),
    );

    ui.rerender(null);
    ui.rerender("b");

    await waitFor(() => expect(toggle()).toBeTruthy());
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
  });

  it("plays a video with the browser's controls", async ({ expect }) => {
    const ui = await show(null);
    ui.rerender("d");
    const video = await screen.findByTestId("attachment-video");
    expect(video.tagName).toBe("VIDEO");
    expect(video.hasAttribute("controls")).toBe(true);
    expect(video.getAttribute("src")).toBe("/api/files/d");
  });

  it("knows a video by its name when the browser left its type blank", ({
    expect,
  }) => {
    expect(attachmentPreview("holiday.MOV", "").kind).toBe("video");
    expect(attachmentPreview("clip.webm", "video/webm").kind).toBe("video");
    expect(attachmentPreview("notes.txt", "text/plain").kind).toBe("text");
  });

  it("fetches current.src or resolveUrl when provided", async ({ expect }) => {
    const requested: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        requested.push(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
        );
        return new Response("hello from custom src", {
          headers: { "content-type": "text/plain" },
        });
      },
      { preconnect: realFetch.preconnect },
    );

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    await alepha.start();

    render(
      <AlephaContext.Provider value={alepha}>
        <AttachmentLightbox
          items={[
            {
              fileId: "custom-1",
              name: "notes.txt",
              mimeType: "text/plain",
              src: "/custom/path/notes.txt",
            },
          ]}
          openId="custom-1"
          onOpenChange={() => {}}
        />
      </AlephaContext.Provider>,
    );

    await waitFor(() => expect(requested).toEqual(["/custom/path/notes.txt"]));
    await waitFor(() =>
      expect(
        screen.getByTestId("attachment-text-preview").textContent,
      ).toContain("hello from custom src"),
    );
  });

  it("uses resolveUrl when provided and item has no explicit src", async ({
    expect,
  }) => {
    const requested: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        requested.push(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url,
        );
        return new Response("hello from resolveUrl", {
          headers: { "content-type": "text/plain" },
        });
      },
      { preconnect: realFetch.preconnect },
    );

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    await alepha.start();

    render(
      <AlephaContext.Provider value={alepha}>
        <AttachmentLightbox
          items={[
            {
              fileId: "resolved-1",
              name: "notes.txt",
              mimeType: "text/plain",
            },
          ]}
          openId="resolved-1"
          resolveUrl={(item) => `/blobs/${item.fileId}`}
          onOpenChange={() => {}}
        />
      </AlephaContext.Provider>,
    );

    await waitFor(() => expect(requested).toEqual(["/blobs/resolved-1"]));
    await waitFor(() =>
      expect(
        screen.getByTestId("attachment-text-preview").textContent,
      ).toContain("hello from resolveUrl"),
    );
  });
});
