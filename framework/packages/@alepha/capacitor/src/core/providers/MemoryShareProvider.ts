import { ShareProvider } from "./ShareProvider.ts";

/**
 * Records the files a spec's app offered.
 */
export class MemoryShareProvider extends ShareProvider {
  public shared: Array<{ name: string; file: Blob }> = [];

  public override async file(file: Blob, name: string): Promise<void> {
    this.shared.push({ name, file });
  }
}
