import { AlephaError } from "alepha";

/**
 * Reads a project export back (#E198), for specs: the archive's files
 * through its central directory, and a file's YAML frontmatter.
 *
 * Deliberately not the writer's own bookkeeping: what a person unzips is
 * what the central directory says, and what a YAML reader gets is what the
 * frontmatter says.
 */
export class ExportBundleReader {
  /**
   * Every file of a `.zip`, by path, inflated.
   */
  public async files(
    archive: Uint8Array<ArrayBuffer>,
  ): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
    const view = new DataView(
      archive.buffer,
      archive.byteOffset,
      archive.byteLength,
    );
    let eocd = -1;
    for (let i = archive.length - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new AlephaError("no end-of-central-directory record");

    const count = view.getUint16(eocd + 10, true);
    let pointer = view.getUint32(eocd + 16, true);
    const out = new Map<string, Uint8Array<ArrayBuffer>>();
    for (let i = 0; i < count; i++) {
      const method = view.getUint16(pointer + 10, true);
      const compressedSize = view.getUint32(pointer + 20, true);
      const nameLength = view.getUint16(pointer + 28, true);
      const extraLength = view.getUint16(pointer + 30, true);
      const commentLength = view.getUint16(pointer + 32, true);
      const localOffset = view.getUint32(pointer + 42, true);
      const name = new TextDecoder().decode(
        archive.subarray(pointer + 46, pointer + 46 + nameLength),
      );

      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const raw = archive.slice(start, start + compressedSize);
      out.set(
        name,
        method === 8
          ? new Uint8Array(
              await new Response(
                new Blob([raw])
                  .stream()
                  .pipeThrough(new DecompressionStream("deflate-raw")),
              ).arrayBuffer(),
            )
          : raw,
      );
      pointer += 46 + nameLength + extraLength + commentLength;
    }
    return out;
  }

  /**
   * A Markdown file's frontmatter, read as YAML reads the export's: one
   * `key: value` per line, each value a JSON scalar or flow list, which YAML
   * 1.2 reads as the same value. And the body after it.
   */
  public frontmatter(text: string): {
    fields: Record<string, unknown>;
    body: string;
  } {
    const lines = text.split("\n");
    if (lines[0] !== "---") throw new AlephaError("no frontmatter");
    const end = lines.indexOf("---", 1);
    if (end < 0) throw new AlephaError("unterminated frontmatter");
    const fields: Record<string, unknown> = {};
    for (const line of lines.slice(1, end)) {
      const colon = line.indexOf(": ");
      const value = line.slice(colon + 2);
      // A bare ISO date (the folio frontmatter's `createdAt`) is a YAML
      // timestamp; kept as its text here.
      fields[line.slice(0, colon)] = /^[[{"\d-]|^(true|false|null)$/.test(value)
        ? this.scalar(value)
        : value;
    }
    return { fields, body: lines.slice(end + 1).join("\n") };
  }

  protected scalar(value: string): unknown {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
}
