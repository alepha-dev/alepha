/**
 * The phone's share sheet, where a file is saved, printed or opened in another
 * app. On the web (this class) the file is downloaded.
 */
export class ShareProvider {
  /**
   * Offer a file. Resolves once the sheet is closed, whatever was chosen.
   */
  public async file(file: Blob, name: string): Promise<void> {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    // The download has read it by then.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
