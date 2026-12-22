import { cn } from "@alepha/ui";
import {
  createSlashCompletion,
  MarkdownEditor as UiMarkdownEditor,
  type MarkdownEditorProps as UiMarkdownEditorProps,
  type SlashMenuItem,
} from "@alepha/ui/markdown-editor";
import { startCompletion } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import { useEffect, useMemo, useRef } from "react";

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
  /**
   * Entries of the `/` menu, on the surfaces that have one.
   */
  slashItems?: SlashMenuItem[];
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

  const slashRef = useRef(props.slashItems);
  slashRef.current = props.slashItems;

  const loreSources = useMemo(
    () => [
      createWikiLinkCompletion(() => suggestionsRef.current ?? []),
      createMentionCompletion(() => mentionsRef.current ?? []),
      createSlashCompletion(() => slashRef.current ?? []),
    ],
    [],
  );

  const completionSources =
    props.wikiLinkSuggestions || props.mentionSuggestions
      ? [...loreSources, ...(props.completionSources ?? [])]
      : props.completionSources;

  // A query typed before its list arrived (`[[#Q` right after the focus that
  // starts loading it, #Q4817) was matched against nothing, and CodeMirror
  // asks again only on the next keystroke: once the lists change, ask now,
  // so the picker opens over the query already there (#Q5833). Each kind's
  // list arrives on its own, so a picker already open over the first one is
  // asked again too. Only while the cursor sits in a query.
  const viewRef = useRef<EditorView | null>(null);
  useEffect(() => {
    const view = viewRef.current;
    if (!view?.hasFocus) return;
    const head = view.state.selection.main.head;
    const before = view.state.sliceDoc(Math.max(0, head - 200), head);
    if (!/(\[\[#[^\]\n]+|@[\w.-]*)$/.test(before)) return;
    startCompletion(view);
  }, [props.wikiLinkSuggestions, props.mentionSuggestions]);

  const {
    wikiLinkSuggestions: _wikiLinkSuggestions,
    mentionSuggestions: _mentionSuggestions,
    slashItems: _slashItems,
    ...rest
  } = props;

  return (
    <UiMarkdownEditor
      {...rest}
      completionSources={completionSources}
      onViewReady={(view, controls) => {
        viewRef.current = view;
        props.onViewReady?.(view, controls);
      }}
      editClassName={cn("lore-md-edit", props.editClassName)}
      viewClassName={cn("lore-md-view", props.viewClassName)}
    />
  );
};

export default LoreMarkdownEditor;
