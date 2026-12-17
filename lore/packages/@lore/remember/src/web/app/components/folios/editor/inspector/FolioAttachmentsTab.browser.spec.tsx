import { DialogProvider, Toaster } from "@alepha/ui";
import { virtualClientFake } from "@lore/core/testing";
import { I18n } from "@lore/core/web";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { FOLIO_ATTACHMENT_MAX_BYTES } from "../../../../../../api/schemas/folioAttachmentLimits.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
import { FolioUploadRefusal, uploadFolioFile } from "../../uploadFolioFile.ts";
import FolioAttachmentsTab from "./FolioAttachmentsTab.tsx";

class FakeLinkProvider extends LinkProvider {
  registered = 0;

  override client(): any {
    return virtualClientFake({
      listAttachments: async () => [],
      registerAttachment: async () => {
        this.registered++;
        return {};
      },
    });
  }
}

/** A file of `size` bytes, without allocating them. */
const fileOf = (name: string, size: number): File => {
  const file = new File(["x"], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "size", { value: size });
  return file;
};

const messages = {
  tooLarge: (name: string, size: string, limit: string) =>
    `${name} is ${size}; attachments are limited to ${limit} MB`,
  tooLargeForServer: (name: string, size: string) =>
    `${name} (${size}) is larger than this server takes`,
  refused: (name: string, reason: string) => `${name} was refused: ${reason}`,
  failed: (name: string, status: string) =>
    `${name} could not be uploaded (status ${status})`,
};

/**
 * A folio attachment over the bucket's cap (#Q5125): refused in the browser
 * before any byte is sent, in a sentence naming the file and the cap, as a
 * 4xx the error inbox leaves out; a server refusal in its own words; a 5xx
 * still an error.
 */
describe("folio attachment uploads", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    await alepha?.stop();
    alepha = undefined;
  });

  it("refuses a file over the cap on the Attachments tab before sending it", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(RememberI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const fake = alepha.inject(FakeLinkProvider);
    const { container } = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <FolioAttachmentsTab folioId="f1" projectId={1} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const input = container.querySelector('input[type="file"]')!;
    fireEvent.change(input, {
      target: { files: [fileOf("codes.docx", 14 * 1024 * 1024)] },
    });

    expect(
      await screen.findByText(
        "codes.docx is 14.0 MB; attachments are limited to 10 MB",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Upload failed")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    expect(fake.registered).toBe(0);
  });

  it("tells a server refusal in its words or the cap's, as a 4xx, and keeps a 5xx an error", async () => {
    const answer = (status: number, body: unknown) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(body, { status })),
      );
    const small = fileOf("notes.txt", 1024);

    // The server's limit may be lower than the bucket's: its words, never
    // the 10 MB restated.
    answer(413, { message: "File exceeds the 8 MB limit" });
    const tooLarge = await uploadFolioFile(small, messages).catch((e) => e);
    expect(tooLarge).toBeInstanceOf(FolioUploadRefusal);
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.message).toBe(
      "notes.txt was refused: File exceeds the 8 MB limit",
    );
    answer(413, {});
    const bare = await uploadFolioFile(small, messages).catch((e) => e);
    expect(bare.status).toBe(413);
    expect(bare.message).toBe(
      "notes.txt (1 KB) is larger than this server takes",
    );

    answer(400, { message: "Files of this type are not accepted" });
    const refused = await uploadFolioFile(small, messages).catch((e) => e);
    expect(refused.status).toBe(400);
    expect(refused.message).toBe(
      "notes.txt was refused: Files of this type are not accepted",
    );

    answer(502, {});
    const failed = await uploadFolioFile(small, messages).catch((e) => e);
    expect(failed).not.toBeInstanceOf(FolioUploadRefusal);
    expect(failed.status).toBeUndefined();
    expect(failed.message).toBe("notes.txt could not be uploaded (status 502)");

    // Exactly at the cap is allowed through to the server.
    answer(200, { id: "file-1" });
    expect(
      await uploadFolioFile(
        fileOf("max.bin", FOLIO_ATTACHMENT_MAX_BYTES),
        messages,
      ),
    ).toEqual({ id: "file-1" });
  });
});
