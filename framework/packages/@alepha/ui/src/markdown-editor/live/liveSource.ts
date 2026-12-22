import { searchPanelOpen } from "@codemirror/search";
import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";

const setFocused = StateEffect.define<boolean>();

/**
 * Held while the mouse button is down: the source shows on release. Shown on
 * press, the line would grow under the pointer and the drag would select
 * other text than the one pointed at.
 */
export const setPointerDown = StateEffect.define<boolean>();

interface LiveSource {
  focused: boolean;
  pointerDown: boolean;
  /**
   * The whole lines the selection touches, whose markdown is shown.
   */
  shown: { from: number; to: number }[];
}

const selectedLines = (state: EditorState): LiveSource["shown"] =>
  state.selection.ranges.map((range) => ({
    from: state.doc.lineAt(range.from).from,
    to: state.doc.lineAt(range.to).to,
  }));

/**
 * Which lines show their markdown: the selection's, while the editor is in
 * use. An editor nobody is typing in, or one that cannot be written, shows
 * none.
 */
export const liveSourceField = StateField.define<LiveSource>({
  create: () => ({ focused: false, pointerDown: false, shown: [] }),
  update: (value, transaction) => {
    let { focused, pointerDown } = value;
    for (const effect of transaction.effects) {
      if (effect.is(setFocused)) focused = effect.value;
      if (effect.is(setPointerDown)) pointerDown = effect.value;
    }
    const { state } = transaction;
    if (pointerDown) {
      const shown = value.shown.map((range) => ({
        from: transaction.changes.mapPos(range.from, -1),
        to: transaction.changes.mapPos(range.to, 1),
      }));
      return { focused, pointerDown, shown };
    }
    // The search panel holds the focus while it moves the selection from one
    // match to the next, and a match inside hidden markdown has to be seen.
    const inUse = (focused || searchPanelOpen(state)) && !state.readOnly;
    const shown = inUse ? selectedLines(state) : [];
    const same =
      focused === value.focused &&
      pointerDown === value.pointerDown &&
      shown.length === value.shown.length &&
      shown.every(
        (range, index) =>
          range.from === value.shown[index].from &&
          range.to === value.shown[index].to,
      );
    return same ? value : { focused, pointerDown, shown };
  },
});

/**
 * Whether the source of anything between `from` and `to` is shown.
 */
export const isSourceShown = (
  state: EditorState,
  from: number,
  to: number,
): boolean =>
  state
    .field(liveSourceField)
    .shown.some((range) => range.from <= to && range.to >= from);

export const liveSource: Extension = [
  liveSourceField,
  EditorView.focusChangeEffect.of((_state, focusing) =>
    setFocused.of(focusing),
  ),
];
