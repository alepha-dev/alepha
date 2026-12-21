import { $logger } from "alepha/logger";

import { ShareProvider } from "./ShareProvider.ts";

/**
 * The share sheet through `@capacitor/share`. The sheet takes a file on the
 * disk, so it is written to the app's cache first (`@capacitor/filesystem`),
 * which the phone empties by itself.
 */
export class NativeShareProvider extends ShareProvider {
  protected readonly log = $logger();

  public override async file(file: Blob, name: string): Promise<void> {
    const [{ Directory, Filesystem }, { Share }] = await Promise.all([
      import("@capacitor/filesystem"),
      import("@capacitor/share"),
    ]);
    const { uri } = await Filesystem.writeFile({
      path: `shared/${this.safeName(name)}`,
      data: await this.base64(file),
      directory: Directory.Cache,
      recursive: true,
    });
    try {
      await Share.share({ files: [uri] });
    } catch (error) {
      // Closing the sheet rejects, as a failure would.
      this.log.debug("The share sheet was closed", error);
    }
  }

  /**
   * A name that stays in its folder, whatever the server called the file.
   */
  protected safeName(name: string): string {
    return (
      name
        .replace(/[/\\:*?"<>|\p{Cc}]/gu, "_")
        .replace(/^\.+/, "")
        .slice(-120) || "file"
    );
  }

  protected async base64(file: Blob): Promise<string> {
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    return url.slice(url.indexOf(",") + 1);
  }
}
