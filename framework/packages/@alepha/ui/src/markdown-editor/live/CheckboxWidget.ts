import { type EditorView, WidgetType } from "@codemirror/view";

/**
 * A task's `[ ]`, drawn as a checkbox that writes `[x]` when ticked.
 */
export class CheckboxWidget extends WidgetType {
  readonly checked: boolean;
  readonly label: string;

  constructor(checked: boolean, label: string) {
    super();
    this.checked = checked;
    this.label = label;
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.label === this.label;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = this.checked;
    input.disabled = view.state.readOnly;
    input.className = "alepha-live-checkbox";
    input.setAttribute("aria-label", this.label);
    input.addEventListener("change", () => {
      const from = view.posAtDOM(input);
      view.dispatch({
        changes: { from, to: from + 3, insert: input.checked ? "[x]" : "[ ]" },
        userEvent: "input",
      });
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
