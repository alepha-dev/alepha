import { cn } from "@alepha/ui";

import { FILE_GLYPHS } from "./fileGlyphs.tsx";
import { fileKindOf } from "./fileKind.ts";

export interface FileIconProps {
  path: string;
  className?: string;
}

/**
 * A repository file's icon, the same wherever one is named: the tree, a
 * directory, a diff, the palette, a bot session.
 */
const FileIcon = (props: FileIconProps) => {
  const kind = fileKindOf(props.path);
  const [hue, glyph] = FILE_GLYPHS[kind];
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      data-kind={kind}
      className={cn("size-4 shrink-0", props.className)}
      style={{ color: `var(--fi-${hue})` }}
    >
      {glyph}
    </svg>
  );
};

export default FileIcon;
