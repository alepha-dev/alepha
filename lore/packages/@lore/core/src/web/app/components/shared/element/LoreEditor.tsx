import {
  type LivePreviewOptions,
  type MarkdownEditorControls,
  type MarkdownEditorMode,
  MarkdownModeToggle,
  type SlashMenuItem,
} from "@alepha/ui/markdown-editor";
import type { EditorView } from "@codemirror/view";
import { type ReactNode, useMemo, useState } from "react";

import MarkdownEditor from "../markdown-editor/MarkdownEditor.tsx";
import type { ElementRef } from "./elementRef.ts";
import { useElementImageUpload } from "./useElementImageUpload.ts";
import { useElementLinks } from "./useElementLinks.ts";

export interface LoreEditorProps {
  element: ElementRef;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /**
   * `"document"` is a body someone came here to read and write — a folio.
   * It gets line numbers and a taller default. `"field"` is a box on a
   * form; it gets neither, and starts in Edit because the author came to
   * fill it in.
   */
  variant?: "document" | "field";
  minHeight?: number;
  /**
   * Handles the `@` picker offers, as display names.
   *
   * ⚠️ **Present only where a mention MEANS something**: the comment
   * surfaces, where `expandCommentReferences` turns a handle into a link and
   * `MentionNotifier` pings its owner. Absent everywhere else, so a folio
   * body or a description never offers a completion that would resolve
   * nowhere from either end.
   */
  mentionSuggestions?: string[];

  /**
   * Freeze the text while a save is in flight.
   *
   * ⚠️ It reaches CodeMirror's own `readOnly`, which is why it exists as a
   * pass-through rather than a `disabled` prop the wrapper swallows: a
   * control that draws itself disabled and still accepts keystrokes is worse
   * than one that never claimed to.
   */
  readOnly?: boolean;

  /**
   * CONTROLLED mode. Pass both to drive the view/edit state from outside —
   * the folio workspace does, because its menu and ⌘E own the mode and
   * it has to survive a re-render.
   *
   * Omit both and the editor owns the state AND renders the toggle itself.
   * That is what the four quest surfaces and the epic description each used
   * to hand-roll: the same `useState` + `MarkdownModeToggle` pair, copied
   * five times.
   */
  mode?: MarkdownEditorMode;
  onModeChange?: (mode: MarkdownEditorMode) => void;
  /**
   * Hide the built-in toggle in uncontrolled mode (rare — a bare field).
   */
  hideModeToggle?: boolean;
  /**
   * `false` suppresses image upload. A protected folio passes it: its bytes
   * must never be written in plaintext beside encrypted content.
   */
  imageUpload?: boolean;
  /**
   * Takes a pasted or dropped file of any kind, not only images: for a
   * surface whose upload keeps it as a folio of its own.
   */
  uploadAnyFile?: boolean;
  /**
   * Renders without the input frame — the folio body's full-bleed look.
   */
  bare?: boolean;
  /**
   * The fixed formatting bar above the editor (feedback #2056). Absent, it
   * follows the variant: on for a `field` (quest, epic and release
   * descriptions), off for a `document`, whose menu already carries
   * every one of these commands.
   */
  formatToolbar?: boolean;
  /**
   * `live` mode only: draws an embed alone on its line, by its token
   * (`#F31`), such as a table folio's rows. `undefined` leaves it a link or
   * an image.
   */
  renderEmbed?: (token: string) => ReactNode | undefined;
  /**
   * The `/` menu of an empty line. Absent, typing `/` opens nothing.
   */
  slashItems?: SlashMenuItem[];
  onViewReady?: (
    view: EditorView | null,
    controls?: MarkdownEditorControls,
  ) => void;
}

const REFERENCES = /!?\[\[[^\]\n]+\]\]/g;
const EMBED = /^!\[\[([^\]\n]+)\]\]$/;

/**
 * The markdown editing surface for any element.
 *
 * The writer half of the pair `LoreViewer` / `LoreEditor`, and the single
 * place that decides what an element's editor can do. Before it there were
 * five near-identical wrappers — `QuestDescriptionEditor`,
 * `EpicDescriptionEditor` and three inline copies in quest dialogs — each
 * re-deciding the mode toggle and the upload target, and only ONE surface
 * (the folio body) ever passed `wikiLinkSuggestions`. So `[[` autocomplete
 * existed on exactly one screen while the syntax it inserts worked on
 * three.
 *
 * Everything a surface used to choose is now derived from `element`:
 * suggestions and the rendered View come from {@link useElementLinks}, and
 * the image-upload target from {@link useElementImageUpload}. A new
 * element kind gets all of it by construction rather than by remembering.
 */
const LoreEditor = (props: LoreEditorProps) => {
  const variant = props.variant ?? "field";
  const [ownMode, setOwnMode] = useState<MarkdownEditorMode>("edit");

  const controlled = props.mode !== undefined;
  const mode = controlled ? props.mode : ownMode;
  // Never undefined: in controlled mode the toggle below is not rendered, so
  // the fallback is only ever reached by a caller that passed `mode` without
  // `onModeChange` — where doing nothing is the honest behaviour.
  const setMode = (controlled ? props.onModeChange : setOwnMode) ?? (() => {});

  const imageUploadHandler = useElementImageUpload(
    props.element,
    props.imageUpload !== false,
  );
  // The picker's lists load on the editor's first focus, not on mount: a
  // quest page always holds the Discussion composer, so "an editor is
  // mounted" was every quest page (#Q4817). Sticky once set.
  const [picker, setPicker] = useState(false);
  const { suggestions, rendered, rewrite } = useElementLinks(
    props.element,
    props.value,
    "title",
    picker,
  );

  const { renderEmbed } = props;
  const live = useMemo<LivePreviewOptions>(
    () => ({
      references: REFERENCES,
      resolve: rewrite,
      renderBlock: renderEmbed
        ? (line) => {
            const token = EMBED.exec(line)?.[1];
            return token === undefined ? undefined : renderEmbed(token);
          }
        : undefined,
    }),
    [rewrite, renderEmbed],
  );

  return (
    // `relative`, so the toggle floats INSIDE the field's top-right corner.
    // It used to sit in a row of its own above the editor, which cost a line
    // of vertical space on every form and read as a label for the field
    // rather than a control on it. Same treatment the folio workspace
    // already gives it, which is why `iconOnly` and `className` exist.
    <div
      className="relative"
      onFocusCapture={picker ? undefined : () => setPicker(true)}
    >
      {!controlled && !props.hideModeToggle && (
        // ⚠️ The BAND is what is positioned here, and the toggle is centred
        // inside it. It used to be `absolute top-1.5` on the button itself,
        // which put its centre 3px below the format-toolbar buttons it shares
        // a row with (feedback #P2118): the toolbar's are 24px at `py-1`,
        // this one is 28px, and no single `top` centres two heights.
        //
        // Both numbers are the frame's rather than hand-tuned. `top-px` is
        // the frame's 1px border, which the toolbar sits below and an offset
        // measured from this wrapper does not - `MarkdownEditorInner`'s
        // `-mt-3` cancels the frame's `p-3` and never the border, which is
        // the pixel the quest's own arithmetic missed. `h-8` is the toolbar's
        // band, `py-1` twice around a `size-6` button, so both centres land
        // 17px below the frame whatever size this button is.
        //
        // Anchored to the TOP of the band rather than centred on the whole
        // toolbar because the toolbar is `flex-wrap`: a narrow field wraps it
        // onto two rows, and the first row is the one this lines up with.
        <div className="absolute top-px right-1.5 z-10 flex h-8 items-center">
          <MarkdownModeToggle
            mode={mode ?? "edit"}
            onChange={setMode}
            iconOnly
            // Transparent with a border, not a filled chip: it sits inside
            // the field, and a solid block in the corner read as a separate
            // control pasted on top of the input rather than part of it.
            className="border bg-transparent"
          />
        </div>
      )}
      <MarkdownEditor
        value={props.value}
        onChange={props.onChange}
        placeholder={props.placeholder}
        readOnly={props.readOnly}
        mode={mode}
        // View mode shows the RESOLVED markdown; Edit always shows the raw
        // stored text, which is what makes the round-trip lossless.
        viewContent={rendered}
        wikiLinkSuggestions={suggestions}
        live={live}
        slashItems={props.slashItems}
        // ⚠️ Passed straight through and NEVER derived here. `LoreEditor`
        // serves the folio body and the two description fields as well, and
        // a mention on any of those links nowhere - so the decision of
        // whether `@` is offered belongs to the caller that knows it is a
        // comment.
        mentionSuggestions={props.mentionSuggestions}
        imageUploadHandler={imageUploadHandler}
        uploadAnyFile={props.uploadAnyFile}
        // EXPLORATION (2026-08-28): off everywhere.
        //
        // `variant === "document"` used to turn the gutter on for folio
        // bodies, on the argument that "the table around line 40" is a
        // usable coordinate in a long document. That argument is real but it
        // is an IDE affordance, and a numbered column down the left is the
        // single strongest cue that you are looking at source rather than at
        // a page. Nothing in the product references a folio line number.
        lineNumbers={false}
        minHeight={props.minHeight ?? (variant === "document" ? 420 : 220)}
        variant={props.bare ? "bare" : undefined}
        formatToolbar={props.formatToolbar ?? variant === "field"}
        onViewReady={props.onViewReady}
      />
    </div>
  );
};

export default LoreEditor;
