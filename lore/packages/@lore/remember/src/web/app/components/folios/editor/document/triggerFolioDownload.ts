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
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
