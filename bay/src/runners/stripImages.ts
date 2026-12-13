/**
 * An agent that looks at screens prints each image it reads, base64, in its
 * stream: the body of every image is replaced by `[image/png, 855 KB]`, and
 * the top-level `tool_use_result` (Claude Code's structured copy of a tool
 * result the line's `message` already carries) is dropped. A line that is
 * not JSON, or holds no image, is left byte for byte as it was.
 */
export const MIN_IMAGE_BODY = 1024;
export const MAX_STRIPPED_LINE = 64 * 1024 * 1024;

export const stripImages = (line: string): string => {
  if (line.length > MAX_STRIPPED_LINE) return line;
  const hasImage = line.includes("image");
  const hasCopy = line.includes('"tool_use_result"');
  if (!hasImage && !hasCopy) return line;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return line;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return line;
  let changed = false;
  const root = value as Record<string, unknown>;
  if (hasCopy && "tool_use_result" in root) {
    delete root.tool_use_result;
    changed = true;
  }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== "object") return;
    const object = node as Record<string, unknown>;
    const media = [object.media_type, object.mimeType, object.type].find(
      (v): v is string => typeof v === "string" && v.startsWith("image/"),
    );
    for (const key of ["data", "base64"]) {
      const body = object[key];
      if (media && typeof body === "string" && body.length >= MIN_IMAGE_BODY) {
        object[key] =
          `[${media}, ${imageSize(Math.floor((body.length * 3) / 4))}]`;
        changed = true;
      }
    }
    for (const child of Object.values(object)) walk(child);
  };
  if (hasImage) walk(root);
  return changed ? JSON.stringify(root) : line;
};

export const imageSize = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
