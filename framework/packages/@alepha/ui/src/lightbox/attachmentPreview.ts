/**
 * Classification of an attachment for previewing inside {@link AttachmentLightbox}.
 *
 * Driven by MIME type first and file extension second, because browsers infer
 * `File.type` from the OS and often send `text/plain` or `""` for markdown,
 * video, or source files.
 */
export type AttachmentPreview =
  | { kind: "image" }
  /**
   * Played in the viewer with the browser's native video controls.
   */
  | { kind: "video" }
  | { kind: "markdown" }
  | {
      kind: "text";
      language: string;
      /**
       * Set on HTML files so the viewer offers both a sandboxed rendered
       * preview and the syntax-highlighted source tab.
       */
      html?: true;
    }
  | { kind: "none" };

/**
 * Extension to syntax-highlighter language mapping. Only languages registered
 * by `MarkdownView` (`HIGHLIGHT_LANGUAGES` in `../markdown/rehypeHighlight.ts`)
 * are listed here so every hint produces real highlighting.
 */
const LANGUAGES: Record<string, string> = {
  json: "json",
  html: "xml",
  htm: "xml",
  xml: "xml",
  yml: "yaml",
  yaml: "yaml",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  css: "css",
  sh: "bash",
  bash: "bash",
  sql: "sql",
  py: "python",
  go: "go",
  rs: "rust",
  toml: "ini",
  ini: "ini",
};

/**
 * Video extensions recognised even when the browser leaves `mimeType` blank.
 */
const VIDEO = new Set(["mp4", "m4v", "webm", "mov", "ogv"]);

/**
 * Text extensions displayed without a syntax-highlighting language hint.
 */
const PLAIN = new Set(["txt", "csv", "tsv", "log", "env", "diff", "patch"]);

/**
 * Determine how an attachment should be previewed from its file name and MIME
 * type.
 */
export const attachmentPreview = (
  name: string,
  mimeType: string,
): AttachmentPreview => {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";

  if (mimeType.startsWith("image/")) {
    return { kind: "image" };
  }
  if (mimeType.startsWith("video/") || VIDEO.has(ext)) {
    return { kind: "video" };
  }
  if (ext === "md" || ext === "markdown") {
    return { kind: "markdown" };
  }
  if (ext === "html" || ext === "htm" || mimeType.startsWith("text/html")) {
    return { kind: "text", language: "xml", html: true };
  }
  if (LANGUAGES[ext]) {
    return { kind: "text", language: LANGUAGES[ext] };
  }
  if (PLAIN.has(ext)) {
    return { kind: "text", language: "" };
  }
  if (mimeType.startsWith("text/")) {
    return { kind: "text", language: "" };
  }
  return { kind: "none" };
};

/**
 * Maximum text payload size (512 KiB) fetched and highlighted inline. Larger
 * files display a notice inviting the reader to download instead.
 */
export const PREVIEW_MAX_BYTES = 512 * 1024;
