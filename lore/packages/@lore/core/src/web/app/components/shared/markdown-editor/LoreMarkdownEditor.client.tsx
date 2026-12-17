import { cn } from "@alepha/ui";
import {
  MarkdownEditor as UiMarkdownEditor,
  type MarkdownEditorProps as UiMarkdownEditorProps,
} from "@alepha/ui/markdown-editor";
import { useMemo, useRef } from "react";

import type { WikiLinkSuggestion } from "../element/wikiLinkSuggestion.ts";
import { createMentionCompletion } from "./mentionCompletion.ts";
import { createWikiLinkCompletion } from "./wikiLinkCompletion.ts";

export interface LoreMarkdownEditorProps extends UiMarkdownEditorProps {
  /**
   * Entries for the `[[` wiki-link picker. Read through a getter ref so
   * changing array identity never rebuilds the editor.
   */
  wikiLinkSuggestions?: WikiLinkSuggestion[];
  /**
   * Handles for the `@` mention picker, passed only on comment surfaces where
   * mentions link and notify.
   */
  mentionSuggestions?: string[];
}

/**
 * Client-only Lore wrapper over `@alepha/ui/markdown-editor` that plugs in
 * `[[` wiki-link and `@` mention completions and preserves the `.lore-md-edit`
 * and `.lore-md-view` hooks used by Lore's folio typography and e2e helpers.
 */
const LoreMarkdownEditor = (props: LoreMarkdownEditorProps) => {
  const suggestionsRef = useRef(props.wikiLinkSuggestions);
  suggestionsRef.current = props.wikiLinkSuggestions;
  const mentionsRef = useRef(props.mentionSuggestions);
  mentionsRef.current = props.mentionSuggestions;

  const loreSources = useMemo(
    () => [
      createWikiLinkCompletion(() => suggestionsRef.current ?? []),
      createMentionCompletion(() => mentionsRef.current ?? []),
    ],
    [],
  );

  const completionSources =
    props.wikiLinkSuggestions || props.mentionSuggestions
      ? [...loreSources, ...(props.completionSources ?? [])]
      : props.completionSources;

  const {
    wikiLinkSuggestions: _wikiLinkSuggestions,
    mentionSuggestions: _mentionSuggestions,
    ...rest
  } = props;

  return (
    <UiMarkdownEditor
      {...rest}
      completionSources={completionSources}
      editClassName={cn("lore-md-edit", props.editClassName)}
      viewClassName={cn("lore-md-view", props.viewClassName)}
    />
  );
};

export default LoreMarkdownEditor;
