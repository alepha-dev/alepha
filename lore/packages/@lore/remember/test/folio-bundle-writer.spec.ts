import { ExportBundle, type ExportPart } from "@lore/core/api";
import { ExportBundleReader } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaSystem, ZipArchive } from "alepha/system";
import { describe, it } from "vitest";

import { FolioBundleWriter, type FolioExportInput } from "../src/api/index.ts";

const bytes = (text: string) =>
  new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;

const folio = (over: Partial<FolioExportInput>): FolioExportInput => ({
  shortId: 52,
  title: 'Notes: "first"\nline',
  summary: "",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
  type: "text",
  protected: false,
  content: "# Notes\n\n![photo](assets/photo.webp)",
  attachments: [],
  ...over,
});

/**
 * Zips a bundle as the export job will, and reads it back.
 */
const roundTrip = async (alepha: Alepha, parts: ExportPart[]) => {
  const files = alepha.inject(ExportBundle).files(parts, {
    project: { id: 1, slug: "acme", title: "Acme" },
    format: "md",
    filters: {},
    generatedAt: "2026-12-09T10:00:00.000Z",
    exportedBy: "ada",
  });
  const archive = alepha.inject(ZipArchive).create(
    files.map((file) => ({
      name: file.path,
      data: file.data(),
      method: file.method,
    })),
  );
  return new ExportBundleReader().files(
    new Uint8Array(
      await new Response(archive).arrayBuffer(),
    ) as Uint8Array<ArrayBuffer>,
  );
};

describe("folio bundle writer", () => {
  it("writes a file folio as its file, beside its title and summary", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with(AlephaSystem);
    const written = alepha.inject(FolioBundleWriter).write(
      folio({
        type: "file",
        title: "Network",
        summary: "The network, drawn.",
        content: "",
        attachments: [
          {
            name: "network (1).png",
            mimeType: "image/png",
            open: () => new Blob([bytes("png")]).stream(),
          },
        ],
      }),
    );

    const files = await roundTrip(alepha, [
      { kind: "folios", count: 1, ...written },
    ]);

    expect([...files.keys()]).toEqual([
      "manifest.json",
      "folios/F52.md",
      "folios/F52/network (1).png",
    ]);
    const { fields, body } = new ExportBundleReader().frontmatter(
      new TextDecoder().decode(files.get("folios/F52.md")),
    );
    expect(fields.title).toBe("Network");
    expect(fields.summary).toBe("The network, drawn.");
    expect(body.trim()).toBe("[network (1).png](F52/network%20%281%29.png)");
  });

  it("writes a text folio, its attachments in its own folder, and the manifest", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with(AlephaSystem);
    const written = alepha.inject(FolioBundleWriter).write(
      folio({
        attachments: [
          {
            name: "photo.webp",
            mimeType: "image/webp",
            open: () => new Blob([bytes("webp")]).stream(),
          },
        ],
      }),
    );

    const files = await roundTrip(alepha, [
      { kind: "folios", count: 1, ...written },
    ]);

    expect([...files.keys()]).toEqual([
      "manifest.json",
      "folios/F52.md",
      "folios/F52/photo.webp",
    ]);
    const text = new TextDecoder().decode(files.get("folios/F52.md"));
    const { fields, body } = new ExportBundleReader().frontmatter(text);
    expect(fields.title).toBe('Notes: "first"\nline');
    expect(fields.shortId).toBe(52);
    expect(body).toContain("![photo](F52/photo.webp)");
    expect(new TextDecoder().decode(files.get("folios/F52/photo.webp"))).toBe(
      "webp",
    );

    const manifest = JSON.parse(
      new TextDecoder().decode(files.get("manifest.json")),
    );
    expect(manifest).toMatchObject({
      version: 1,
      project: { slug: "acme" },
      kinds: ["folios"],
      counts: { quests: 0, epics: 0, folios: 1, attachments: 1 },
      leftOut: [],
    });
  });

  it("writes a table folio as CSV", async ({ expect }) => {
    const alepha = Alepha.create().with(AlephaSystem);
    const written = alepha.inject(FolioBundleWriter).write(
      folio({
        type: "table",
        content: "",
        table: {
          columns: [{ id: "c1", name: "Name", type: "text" }],
          rows: [{ cells: { c1: "a, b" } }],
        },
      }),
    );
    const files = await roundTrip(alepha, [
      { kind: "folios", count: 1, ...written },
    ]);

    expect(new TextDecoder().decode(files.get("folios/F52.csv"))).toContain(
      '"a, b"',
    );
  });

  it("leaves a protected folio out and names it in the manifest", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with(AlephaSystem);
    const written = alepha
      .inject(FolioBundleWriter)
      .write(folio({ protected: true, title: "Secrets" }));
    const files = await roundTrip(alepha, [
      { kind: "folios", count: 0, ...written },
    ]);

    expect([...files.keys()]).toEqual(["manifest.json"]);
    const manifest = JSON.parse(
      new TextDecoder().decode(files.get("manifest.json")),
    );
    expect(manifest.leftOut).toEqual([
      { kind: "folios", ref: "F52", title: "Secrets", reason: "protected" },
    ]);
  });

  it("points assets references at the folio's folder, in links and HTML", ({
    expect,
  }) => {
    const writer = Alepha.create().inject(FolioBundleWriter);
    expect(
      writer.pointAssets(
        '[a](assets/a.pdf) <img src="assets/b.png"> not/assets/c',
        "F7",
      ),
    ).toBe('[a](F7/a.pdf) <img src="F7/b.png"> not/assets/c');
  });
});
