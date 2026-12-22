import { cn } from "@alepha/ui";

import { FOLDER_GLYPHS } from "./folderGlyphs.tsx";

export interface FolderIconProps {
  name: string;
  open?: boolean;
  className?: string;
}

/**
 * A repository folder: one silhouette, with a mark cut into its front for the
 * names a repository uses again and again (`src`, `test`, `migrations`...).
 */
const FolderIcon = (props: FolderIconProps) => {
  const [hue, glyph] = Object.hasOwn(FOLDER_GLYPHS, props.name)
    ? FOLDER_GLYPHS[props.name]!
    : ["folder", null];
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      data-folder={props.name}
      className={cn("size-4 shrink-0", props.className)}
      style={{ color: `var(--fi-${hue})` }}
    >
      <path
        d="M1.400 4A1.500 1.5 0 0 1 2.9 2.5h2.900c.5 0 .9.2 1.2.6l.7.9h5.400a1.500 1.5 0 0 1 1.5 1.5v6.600a1.500 1.5 0 0 1-1.5 1.5H2.900a1.500 1.5 0 0 1-1.5-1.5z"
        fill="currentColor"
        opacity={props.open ? 0.45 : 0.7}
      />
      {props.open ? (
        <path
          d="M3.200 6.2h11.300c.7 0 1.1.6.9 1.2l-1.5 5.1c-.2.7-.7 1.1-1.4 1.1H2.500c-.8 0-1.2-.6-1-1.3l1-5.2c.1-.6.4-.9.7-.9z"
          fill="currentColor"
        />
      ) : (
        <path
          d="M1.400 6.2h13.200v5.900a1.500 1.5 0 0 1-1.5 1.5H2.900a1.500 1.5 0 0 1-1.5-1.5z"
          fill="currentColor"
        />
      )}
      <g style={{ color: "var(--fi-ink)" }}>{glyph}</g>
    </svg>
  );
};

export default FolderIcon;
