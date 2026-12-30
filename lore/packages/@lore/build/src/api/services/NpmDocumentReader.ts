import { AlephaError } from "alepha";

/**
 * Reads the few fields Lore keeps out of npm's full document of a package
 * (#Q6658), as its bytes arrive.
 *
 * ⚠️ The document weighs up to 69 MB, nearly all of it the manifest of every
 * version. Given whole to `JSON.parse`, it held the event loop for up to a
 * second, and Lore answered nobody meanwhile. Here each byte is looked at
 * once, what is not kept is dropped on the way, and `JSON.parse` only reads
 * the rest: a few hundred KB.
 *
 * One reader per document: {@link push} each piece in order, then
 * {@link finish}. The caller lets the event loop turn between two pieces.
 *
 * What is dropped is followed by its quotes and brackets only, so a mistake
 * inside it goes unseen. A document cut short is refused.
 */
export class NpmDocumentReader {
  /**
   * What is kept of a document, all together: ten times `@prisma/client`'s,
   * the most published package Lore has met.
   */
  public static readonly MAX_KEPT_BYTES = 6 * 1024 * 1024;

  /**
   * The members kept: with their value, or with the names it holds.
   */
  protected static readonly MEMBERS: ReadonlyMap<string, "value" | "names"> =
    new Map([
      ["dist-tags", "value"],
      ["time", "value"],
      ["repository", "value"],
      ["versions", "names"],
    ]);

  protected static readonly QUOTE = 0x22;
  protected static readonly BACKSLASH = 0x5c;
  protected static readonly COMMA = 0x2c;
  protected static readonly COLON = 0x3a;
  protected static readonly OPEN_BRACE = 0x7b;
  protected static readonly CLOSE_BRACE = 0x7d;
  protected static readonly OPEN_BRACKET = 0x5b;
  protected static readonly CLOSE_BRACKET = 0x5d;
  protected static readonly SPACE = 0x20;

  protected readonly encoder = new TextEncoder();
  protected readonly kept: Uint8Array[] = [];
  protected keptBytes = 0;

  protected depth = 0;
  protected inString = false;
  protected escaped = false;
  protected ended = false;
  /**
   * Whether the bytes being read are kept.
   */
  protected copying = false;
  /**
   * The name of the document's member being read, then what becomes of its
   * value.
   */
  protected name: Uint8Array[] = [];
  protected naming = false;
  protected member: "value" | "names" | "dropped" | undefined;
  /**
   * Whether `versions` turned out to be an object, whose names are read.
   */
  protected listing = false;

  /**
   * The next bytes of the document. They are not held once it returns.
   */
  public push(bytes: Uint8Array): void {
    const R = NpmDocumentReader;
    let from = 0;
    let inString = this.inString;
    let escaped = this.escaped;
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (byte === R.BACKSLASH) escaped = true;
        else if (byte === R.QUOTE) {
          inString = false;
          if (this.naming) {
            this.name.push(bytes.slice(from, i + 1));
            this.naming = false;
          }
        }
        continue;
      }
      switch (byte) {
        case R.QUOTE:
          this.inside();
          inString = true;
          if (this.depth === 1 && this.member === undefined) {
            this.naming = true;
            this.name = [];
            from = i;
          }
          break;
        case R.OPEN_BRACE:
        case R.OPEN_BRACKET:
          if (this.depth === 0) {
            if (this.ended || byte !== R.OPEN_BRACE) this.refuse();
            this.keep("{");
          } else if (
            this.depth === 1 &&
            this.member === "names" &&
            byte === R.OPEN_BRACE
          ) {
            this.listing = true;
            this.copying = true;
            from = i;
          }
          this.depth++;
          break;
        case R.CLOSE_BRACE:
        case R.CLOSE_BRACKET:
          this.inside();
          this.depth--;
          if (this.depth === 0) {
            this.endMember(bytes, from, i);
            this.keep("}");
            this.ended = true;
          } else if (this.depth === 1 && this.listing) {
            if (!this.copying) from = i;
            this.keep(bytes.slice(from, i + 1));
            this.copying = false;
            this.listing = false;
            this.member = "dropped";
          }
          break;
        case R.COMMA:
          if (this.depth === 1) this.endMember(bytes, from, i);
          else if (this.depth === 2 && this.listing) {
            this.copying = true;
            from = i;
          }
          break;
        case R.COLON:
          if (this.depth === 1) {
            this.startMember();
            from = i + 1;
          } else if (this.depth === 2 && this.listing) {
            this.keep(bytes.slice(from, i + 1));
            this.keep("0");
            this.copying = false;
          }
          break;
        default:
          if (this.depth === 0 && byte > R.SPACE) this.refuse();
      }
    }
    this.inString = inString;
    this.escaped = escaped;
    if (this.naming) this.name.push(bytes.slice(from));
    else if (this.copying) this.keep(bytes.slice(from));
  }

  /**
   * The document with the kept members alone, each version of `versions`
   * holding `0` in place of its manifest.
   */
  public finish(): Record<string, unknown> {
    if (!this.ended) this.refuse();
    return JSON.parse(this.textOf(this.kept));
  }

  protected startMember(): void {
    if (this.member !== undefined) this.refuse();
    const name = JSON.parse(this.textOf(this.name)) as string;
    this.member = NpmDocumentReader.MEMBERS.get(name) ?? "dropped";
    if (this.member === "dropped") return;
    this.keep(`${this.kept.length > 1 ? "," : ""}${JSON.stringify(name)}:`);
    this.copying = this.member === "value";
  }

  protected endMember(bytes: Uint8Array, from: number, to: number): void {
    if (this.member === "value") this.keep(bytes.slice(from, to));
    // `versions` was no object, and names nothing.
    else if (this.member === "names") this.keep("null");
    this.copying = false;
    this.member = undefined;
  }

  protected keep(part: Uint8Array | string): void {
    const bytes = typeof part === "string" ? this.encoder.encode(part) : part;
    this.keptBytes += bytes.length;
    if (this.keptBytes > NpmDocumentReader.MAX_KEPT_BYTES) {
      throw new AlephaError("npm's answer is too large");
    }
    this.kept.push(bytes);
  }

  protected textOf(parts: Uint8Array[]): string {
    const decoder = new TextDecoder();
    return (
      parts.map((it) => decoder.decode(it, { stream: true })).join("") +
      decoder.decode()
    );
  }

  /**
   * Refuses what only stands inside the document.
   */
  protected inside(): void {
    if (this.depth === 0) this.refuse();
  }

  protected refuse(): never {
    throw new AlephaError("npm's answer is not a document");
  }
}
