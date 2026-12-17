import type { useI18n } from "alepha/react/i18n";
import {
  Bold,
  Code,
  EyeOff,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  Quote,
  SquareCode,
} from "lucide-react";

import type { MarkdownCommandId } from "./markdownCommands.ts";

export type MarkdownToolbarActionId = Extract<
  MarkdownCommandId,
  | "edit.bold"
  | "edit.italic"
  | "edit.code"
  | "edit.spoiler"
  | "insert.link"
  | "insert.heading1"
  | "insert.heading2"
  | "insert.heading3"
  | "insert.bulletList"
  | "insert.quote"
  | "insert.codeBlock"
>;

export interface MarkdownToolbarAction {
  id: MarkdownToolbarActionId;
  Icon: typeof Bold;
}

/**
 * Shared button groups used by both the fixed formatting bar and the floating
 * selection toolbar.
 */
export const MARKDOWN_TOOLBAR_GROUPS: MarkdownToolbarAction[][] = [
  [
    { id: "edit.bold", Icon: Bold },
    { id: "edit.italic", Icon: Italic },
    { id: "edit.code", Icon: Code },
    { id: "edit.spoiler", Icon: EyeOff },
    { id: "insert.link", Icon: Link },
  ],
  [
    { id: "insert.heading1", Icon: Heading1 },
    { id: "insert.heading2", Icon: Heading2 },
    { id: "insert.heading3", Icon: Heading3 },
  ],
  [
    { id: "insert.bulletList", Icon: List },
    { id: "insert.quote", Icon: Quote },
    { id: "insert.codeBlock", Icon: SquareCode },
  ],
];

/**
 * Resolve the localized label for a markdown toolbar action using literal
 * translation keys so every key is statically verifiable.
 */
export const markdownToolbarLabel = (
  tr: ReturnType<typeof useI18n>["tr"],
  id: MarkdownToolbarActionId,
): string => {
  switch (id) {
    case "edit.bold":
      return tr("markdownEditor.action.bold", { default: "Bold" });
    case "edit.italic":
      return tr("markdownEditor.action.italic", { default: "Italic" });
    case "edit.code":
      return tr("markdownEditor.action.code", { default: "Inline code" });
    case "edit.spoiler":
      return tr("markdownEditor.action.spoiler", { default: "Spoiler" });
    case "insert.link":
      return tr("markdownEditor.action.link", { default: "Link" });
    case "insert.heading1":
      return tr("markdownEditor.action.heading1", { default: "Heading 1" });
    case "insert.heading2":
      return tr("markdownEditor.action.heading2", { default: "Heading 2" });
    case "insert.heading3":
      return tr("markdownEditor.action.heading3", { default: "Heading 3" });
    case "insert.bulletList":
      return tr("markdownEditor.action.bulletList", {
        default: "Bulleted list",
      });
    case "insert.quote":
      return tr("markdownEditor.action.quote", { default: "Quote" });
    case "insert.codeBlock":
      return tr("markdownEditor.action.codeBlock", { default: "Code block" });
  }
};
