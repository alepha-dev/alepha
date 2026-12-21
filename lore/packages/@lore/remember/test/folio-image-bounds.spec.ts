import { describe, it } from "vitest";

import { FOLIO_IMAGE_MAX_WIDTH } from "../src/web/index.ts";

/**
 * Every folio upload downscales an image through the SAME bound. There is one
 * upload path since #Q5962, `useFolioUpload`, for the tree, a paste and a
 * drop in a text: this holds it to that, and to sending the resized file.
 *
 * Asserted by reading the source: calling `resizeImage` and then sending the
 * original anyway compresses nothing while looking entirely correct.
 */
const read = async (path: string): Promise<string> => {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  return readFile(join(import.meta.dirname, "..", path), "utf8");
};

const UPLOAD_PATHS = ["src/web/app/components/folios/useFolioUpload.ts"];

describe("folio image uploads are always downscaled", () => {
  for (const path of UPLOAD_PATHS) {
    it(`${path} resizes before uploading`, async ({ expect }) => {
      const source = await read(path);
      expect(source).toContain("resizeImage");
      // The shared constant, never a local literal — two entry points
      // disagreeing on the bound is a bug with no visible cause.
      expect(source).toContain("FOLIO_IMAGE_MAX_WIDTH");
      expect(source).not.toMatch(/maxWidth:\s*\d+/);
    });

    it(`${path} uploads the RESIZED file, not the original`, async ({
      expect,
    }) => {
      const source = await read(path);
      // The subtle way to get this wrong is to call `resizeImage` and then
      // append the original anyway — which compresses nothing while looking
      // entirely correct. `resizeImage` also renames `.png` to `.webp` when
      // it re-encodes, so the appended file is what decides the stored
      // attachment name too.
      // `uploadFolioFile` (#Q5125) sends what it is handed: what matters is
      // that it is handed the resized file.
      expect(source).toMatch(/uploadFolioFile\(\s*file,/);
      expect(source).not.toMatch(/uploadFolioFile\(\s*original/);
    });
  }

  it("uploadFolioFile sends the file it is handed", async ({ expect }) => {
    const source = await read(
      "src/web/app/components/folios/uploadFolioFile.ts",
    );
    expect(source).toContain('form.append("file", file)');
  });

  it("uses a bound suited to the prose measure, not the logo's", ({
    expect,
  }) => {
    // 256 is the project logo's bound (a 32px box). A folio image renders at
    // the document's full width, so reusing that number would visibly
    // degrade every screenshot.
    expect(FOLIO_IMAGE_MAX_WIDTH).toBeGreaterThanOrEqual(1024);
  });
});
