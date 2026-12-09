/**
 * Hands a file to the browser as a download (#E198): an object URL on a
 * link that is clicked, then let go.
 *
 * A service, so a spec substitutes it and reads what would have been saved
 * instead of clicking a link jsdom cannot follow.
 */
export class BrowserDownload {
  public save(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}
