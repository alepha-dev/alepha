/**
 * Browser-side download trigger via an in-memory blob URL. Works
 * synchronously, no server round-trip.
 */
export const triggerFolioDownload = (
  filename: string,
  body: string | Blob,
  mime: string,
): void => {
  const blob =
    typeof body === "string" ? new Blob([body], { type: mime }) : body;
  const url = URL.createObjectURL(blob);
  triggerFolioLink(url, filename);
  URL.revokeObjectURL(url);
};

/**
 * Downloads what `href` serves, without leaving the page.
 */
export const triggerFolioLink = (href: string, filename: string): void => {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};
