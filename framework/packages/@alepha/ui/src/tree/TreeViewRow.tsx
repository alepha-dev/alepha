import { ChevronDown, ChevronRight } from "lucide-react";
import {
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type ReactElement,
  type CSSProperties,
  type ReactNode,
} from "react";

import { ContextMenu, ContextMenuTrigger } from "../core/ContextMenu.tsx";
import { cn } from "../core/utils.ts";
import type { TreeDropPosition, TreeNode } from "./treeModel.ts";
import type { TreeRowState } from "./TreeView.tsx";
import { TreeViewRenameInput } from "./TreeViewRenameInput.tsx";

/**
 * The slots and callbacks a row reads, behind an object whose identity never
 * changes for the life of the tree.
 *
 * ⚠️ Rows never receive a raw consumer callback. `TreeView` builds this once
 * (see its `implRef` block) so a consumer passing inline arrows still gets a
 * memo that holds. Every method here reads through that ref, so it can be
 * held forever and still call the current implementation.
 */
/**
 * How a row was activated, for a tree that selects a range (#Q3654).
 */
export interface TreeSelectOptions {
  /**
   * Shift was held: extend the selection from its anchor to this row.
   */
  shift: boolean;
}

export interface TreeViewFacade<T = undefined> {
  select: (node: TreeNode<T>, options?: TreeSelectOptions) => void;
  toggle: (id: string) => void;
  doubleClick: (node: TreeNode<T>) => void;
  renderIcon: (node: TreeNode<T>, state: TreeRowState) => ReactNode;
  renderLabel: (node: TreeNode<T>, state: TreeRowState) => ReactNode;
  renderTrailing: (node: TreeNode<T>, state: TreeRowState) => ReactNode;
  onDragStart: (id: string) => void;
  onDragOver: (id: string, position: TreeDropPosition) => void;
  onDrop: (id: string) => void;
  /**
   * Whether the tree takes OS files dropped on a row (`onFilesDrop`).
   */
  acceptsFiles: () => boolean;
  onFileDragOver: (id: string) => void;
  onFileDragEnd: () => void;
  onFilesDrop: (id: string, files: File[]) => void;
  onDragEnd: () => void;
  commitRename: (id: string, name: string) => void;
  cancelRename: () => void;
  renderMenu: (node: TreeNode<T>) => ReactNode;
  /**
   * Reports that a row took the focus, so the tree moves its one tab stop
   * there.
   */
  focus: (id: string) => void;
}

export interface TreeViewRowProps<T = undefined> {
  node: TreeNode<T>;
  depth: number;
  /**
   * Stable for the life of the tree, which is what lets this component be
   * memoised at all. See {@link TreeViewFacade}.
   */
  facade: TreeViewFacade<T>;
  /**
   * The state flags are passed as PRIMITIVES rather than derived from the
   * tree state here. That is the whole reason the memo below holds: a toggle
   * changes `rows` and `collapsed`, so any prop carrying the state object
   * would change identity on every row.
   */
  isCollapsed: boolean;
  isSelected: boolean;
  isRenaming: boolean;
  isDragging: boolean;
  /**
   * Whether this tree has drag and drop turned on. Off, the row attaches no
   * drag handler at all: a read-only tree must not pay for a capability it
   * never uses.
   */
  isDraggable: boolean;
  /**
   * Whether this tree accepts OS files dropped onto rows (`onFilesDrop`).
   */
  acceptsFiles: boolean;
  /**
   * Whether ANY row of this tree is being dragged, which is not the same
   * question as {@link TreeViewRowProps.isDragging}. `handleDragOver` needs it
   * to tell an internal drag from an external one that carries no files.
   */
  isDragActive: boolean;
  /**
   * Whether a drop over this row would move anything: its folder (the
   * branch, or a leaf's parent) is neither the dragged node's own folder nor
   * inside the dragged branch. Refused, the row still REPORTS the hover, so
   * the highlight leaves the last folder, but the cursor says "no drop".
   */
  dropAllowed: boolean;
  /**
   * This row belongs to the folder the drop targets (the folder's row and
   * everything shown beneath it), highlighted as one block.
   */
  inDropBlock: boolean;
  /**
   * Whether the consumer supplied a `renderMenu` slot. A primitive rather than
   * the slot itself, so the memo still holds: the slot travels on the facade.
   */
  hasMenu: boolean;
  /**
   * Whether this row is the tree's one tab stop (`tabIndex` 0). Every other
   * row is `-1` and is reached with the arrow keys, as `role="tree"` asks.
   */
  isTabStop: boolean;
}

/**
 * One row of a `TreeView`: the disclosure column (a chevron on a branch, a
 * spacer on a leaf), the icon slot, the label, and the trailing slot, over the
 * indent geometry.
 *
 * ## Drag and drop, and why it is native rather than @dnd-kit
 *
 * `@dnd-kit` is the house drag library in the applications that consume this
 * package (kanban boards, file browsers), and it is the wrong tool **here
 * specifically**. Three drop zones per row is about forty lines of
 * `onDragOver` arithmetic natively, against writing custom collision detection
 * for a library built around a single drop target per area. Recorded so it is
 * not re-litigated.
 *
 * A drop names a FOLDER, as in a file manager: over a branch, that branch;
 * over a leaf, the folder that holds it. The tree is sorted by its
 * comparator, so it draws no line between two rows (the 28/44/28 zones did,
 * and promised a place the sort then ignored): it lights the target folder's
 * rows as one block, refuses with the "no drop" cursor a drop that would
 * change nothing, and the dragged image is a compact label of the name.
 *
 * The row reports gestures and resolves nothing: `resolveDrop` is the
 * consumer's to call, because only it knows whether the resulting parent
 * change is legal in its own domain.
 *
 * ## Inline rename, and the context menu as a SLOT
 *
 * A row in rename mode swaps its label for {@link TreeViewRenameInput}. The
 * verbs of the context menu are never this component's business: it takes a
 * `renderMenu` slot and wraps the row in `ContextMenu` only when one is
 * given, so a consumer keeps its own menu with its own routes.
 */
const TreeViewRowImpl = <T,>(props: TreeViewRowProps<T>): ReactElement => {
  const { node, depth, facade, isCollapsed, isSelected } = props;
  const state: TreeRowState = {
    collapsed: isCollapsed,
    selected: isSelected,
    renaming: props.isRenaming,
    dragging: props.isDragging,
  };

  /**
   * One gesture, one meaning: a click opens the row it is on.
   *
   * ⚠️ The `e.detail > 1` guard is not optional. A real double click fires
   * click, click, then dblclick, so without it the two clicks toggle a
   * branch twice and it ends collapsed: a different outcome from the single
   * click that shares its first half, reached by doing the same thing
   * faster. It costs no timer and no latency, since `detail` is the
   * browser's own counter for the burst and is already on the event.
   */
  const handleClick = (e: MouseEvent): void => {
    if (props.isRenaming) return;
    if (e.detail > 1) return;
    facade.select(node, { shift: e.shiftKey });
  };

  /**
   * After the burst's one select, and never instead of it. A shift double
   * click is still a range being picked.
   */
  const handleDoubleClick = (e: MouseEvent): void => {
    if (props.isRenaming || e.shiftKey) return;
    facade.doubleClick(node);
  };

  const handleKeyDown = (e: KeyboardEvent): void => {
    if (props.isRenaming) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    facade.select(node, { shift: e.shiftKey });
  };

  const handleToggle = (e: MouseEvent): void => {
    e.stopPropagation();
    facade.toggle(node.id);
  };

  const handleDragStart = (e: DragEvent<HTMLDivElement>): void => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", node.id);
    setDragLabel(e);
    facade.onDragStart(node.id);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    if (isFileDrag(e)) {
      // An OS file drag lands only where the consumer said files may, and is
      // never treated as a re-parent.
      const accepted = facade.acceptsFiles();
      e.dataTransfer.dropEffect = accepted ? "copy" : "none";
      if (accepted) facade.onFileDragOver(node.id);
      return;
    }
    if (!props.isDragActive) return;
    // One zone per row: a drop names a folder, never a place between rows,
    // which a sorted tree could not keep. A branch is the folder; a leaf
    // stands for the folder that holds it (`resolveDrop` reads `before` so).
    e.dataTransfer.dropEffect = props.dropAllowed ? "move" : "none";
    const position: TreeDropPosition = node.branch ? "inside" : "before";
    facade.onDragOver(node.id, position);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    if (isFileDrag(e)) {
      facade.onFileDragEnd();
      if (facade.acceptsFiles()) {
        facade.onFilesDrop(node.id, [...e.dataTransfer.files]);
      }
      return;
    }
    facade.onDrop(node.id);
  };

  const handlesDrop = props.isDraggable || props.acceptsFiles;

  // The row's own attributes, built once: the same element is rendered
  // directly, or handed to `ContextMenuTrigger`'s `render` prop when the
  // consumer supplied a menu. Duplicating the list for the two branches is
  // exactly how the two would drift.
  const rowProps = {
    "data-slot": "tree-view-row",
    role: "treeitem",
    // The rows are a flat list rather than nested `role="group"` elements,
    // so depth is spoken through `aria-level`, which is the flat
    // equivalent.
    "aria-level": depth + 1,
    "aria-expanded": node.branch ? !isCollapsed : undefined,
    "aria-selected": isSelected || undefined,
    tabIndex: props.isTabStop ? 0 : -1,
    onFocus: (e: FocusEvent) => {
      if (e.target === e.currentTarget) facade.focus(node.id);
    },
    // Selection is otherwise only a background class, which is not
    // something a test (or a future stylesheet) can address.
    "data-selected": isSelected || undefined,
    // The target folder's block, addressable as the selection is.
    "data-drop-block": props.inDropBlock || undefined,
    draggable: props.isDraggable && !props.isRenaming,
    onDragStart: props.isDraggable ? handleDragStart : undefined,
    onDragOver: handlesDrop ? handleDragOver : undefined,
    onDrop: handlesDrop ? handleDrop : undefined,
    onDragEnd: props.isDraggable ? facade.onDragEnd : undefined,
    onClick: handleClick,
    onDoubleClick: handleDoubleClick,
    onKeyDown: handleKeyDown,
    className: cn(
      // `group/tree-row` is NAMED, not a bare `group`: a consumer's icon
      // slot tracks this row's hover and selected background through it,
      // and a bare group here would also be captured by any `group-*`
      // utility inside the parts nested below. The row's fixed look, its
      // selected state and its indent guides live in `styles.css`
      // (`[data-slot="tree-view-row"]`): only what varies stays here.
      "group/tree-row",
      // The press. Suppressed while dragging, because a transform on a
      // drag source moves the browser's own drag image with it.
      !props.isDragging && !props.isRenaming && "active:translate-y-px",
      props.isDragging && "opacity-45",
      // The folder the drop targets, as one block: its row and all of its
      // shown rows, the way a file manager lights the folder a file goes in.
      props.inDropBlock && "bg-primary/15",
    ),
    style: {
      paddingInlineStart: `${INDENT_BASE_PX + depth * INDENT_STEP_PX}px`,
      // Indent guides, as pure CSS: one hairline per ancestor level,
      // painted as a repeating gradient clipped to the indent area so it
      // can never run under the label. A background IMAGE, so the row's
      // background COLOUR (hover, selection) still shows through
      // underneath. A background has no logical side, so the gradient and
      // its origin are custom properties the `rtl:` classes in `className` flip.
      ...(depth > 0 && {
        "--tree-guide-origin": `${INDENT_GUIDE_ORIGIN_PX}px`,
        "--tree-guide-step": `${INDENT_STEP_PX}px`,
        backgroundSize: `${depth * INDENT_STEP_PX}px 100%`,
        backgroundRepeat: "no-repeat",
      }),
    } as CSSProperties,
  };

  const content = (
    <>
      {isSelected && (
        // The accent bar. A selected row used to differ from its
        // neighbours by a background tint alone, which several themes
        // render almost invisibly.
        <span
          aria-hidden
          className="bg-primary pointer-events-none absolute inset-y-0 start-0 w-0.5"
        />
      )}
      {node.branch ? (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={handleToggle}
          // Two quick toggles, not a double click on the row.
          onDoubleClick={(e) => e.stopPropagation()}
          className="flex h-3.5 shrink-0 items-center justify-center"
          style={{ width: DISCLOSURE_BOX_PX }}
        >
          {isCollapsed ? (
            <ChevronRight className="size-3 opacity-60 rtl:-scale-x-100" />
          ) : (
            <ChevronDown className="size-3 opacity-60" />
          )}
        </button>
      ) : (
        <span
          className="inline-block shrink-0"
          style={{ width: DISCLOSURE_BOX_PX }}
        />
      )}
      {facade.renderIcon(node, state)}
      {props.isRenaming ? (
        <TreeViewRenameInput
          name={node.name}
          onCommit={(name) => facade.commitRename(node.id, name)}
          onCancel={facade.cancelRename}
        />
      ) : (
        /*
         * The label is its OWN element, separate from the row's click
         * handler and from the disclosure button, so a consumer that needs
         * an anchor here one day changes this line rather than the row.
         */
        <span data-slot="tree-view-label" className="min-w-0 flex-1 truncate">
          {facade.renderLabel(node, state)}
        </span>
      )}
      {!props.isRenaming && facade.renderTrailing(node, state)}
    </>
  );

  if (!props.hasMenu) return <div {...rowProps}>{content}</div>;

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div {...rowProps} />}>
        {content}
      </ContextMenuTrigger>
      {facade.renderMenu(node)}
    </ContextMenu>
  );
};

/**
 * How far one level of nesting indents a row, in pixels.
 *
 * Shared by the row's own left padding and by the indent guides drawn behind
 * it, so the two cannot drift: a guide that does not line up with the column
 * it belongs to is worse than no guide.
 */
export const INDENT_STEP_PX = 13;

/**
 * The row's own base padding: where a depth-0 row's content starts.
 */
export const INDENT_BASE_PX = 8;

/**
 * The width of the disclosure column: the chevron button on a branch, and the
 * spacer that stands in for it on a leaf.
 *
 * Applied as a style rather than a `w-3.5` class **on purpose**: it is also
 * half of {@link INDENT_GUIDE_ORIGIN_PX}, so a class here would let the box be
 * resized while the guides stayed where they were. One number, two consumers,
 * no way to move one without the other.
 */
export const DISCLOSURE_BOX_PX = 14;

/**
 * Where the first level's guide is painted.
 *
 * ⚠️ **Not the same as {@link INDENT_BASE_PX}, and it used to be.** The rule
 * is not "the same number twice" but "a guide is centred on the disclosure
 * column of the level it marks", which is what a reader perceives as aligned.
 * Sharing the row's base padding put every guide 7px to the LEFT of its own
 * chevron, at every depth.
 *
 * Derived rather than typed, because the correction is exactly half the
 * disclosure box: the eyeballed 14 and the computed 15 are both within a pixel
 * of right, and only one of them survives the chevron changing size.
 *
 * ⚠️ The gradient paints its hairline from this x, so the 1px line occupies
 * `[15, 16)` and its own centre is half a pixel right of the chevron's.
 * Deliberate: `14.5` would centre the line exactly and cost the hairline its
 * crispness on a 1x display, which is a worse trade for a 1px rule than half a
 * pixel of offset. Known, not overlooked.
 */
export const INDENT_GUIDE_ORIGIN_PX = INDENT_BASE_PX + DISCLOSURE_BOX_PX / 2;

/**
 * Whether a drag carries OS files rather than one of this tree's own rows.
 *
 * `dataTransfer.types` is the only readable signal during `dragover`:
 * `dataTransfer.files` is empty until `drop`, because the browser withholds
 * the bytes so a page cannot read a file merely by being dragged across it.
 * Checking the tree's drag id instead would be wrong in the other direction:
 * it is unset for an external drag, but also unset in the frame before an
 * internal drag's `dragstart` state lands.
 */
const isFileDrag = (e: DragEvent<HTMLElement>): boolean =>
  [...e.dataTransfer.types].includes("Files");

/**
 * Memoised, and the props above are shaped so that the DEFAULT shallow
 * comparison is enough: every one of them is a primitive, a node the tree
 * model memoises, or the facade that never changes identity.
 *
 * Before this discipline existed, one toggle re-rendered every visible row
 * along with its handlers: `rows` was already memoised, but each row received
 * the whole tree-state object, which is rebuilt on every render along with all
 * of its callbacks. Now a toggle re-renders only the rows whose own props
 * changed: the branch that opened, plus the rows that appeared or disappeared
 * beneath it.
 *
 * ⚠️ A prop added here must be shallow-comparable, or the memo silently stops
 * holding and nothing goes red. Anything that is not a primitive belongs on
 * the facade.
 */
export const TreeViewRow = memo(TreeViewRowImpl) as typeof TreeViewRowImpl;

/**
 * The image dragged under the pointer: a compact label of the row's name,
 * not the browser's snapshot of the whole row with its indent and trailing
 * icons. Built off-screen, handed to the browser, and removed on the next
 * frame, once the browser has rendered it.
 */
const setDragLabel = (e: DragEvent<HTMLDivElement>): void => {
  if (typeof e.dataTransfer.setDragImage !== "function") return;
  const text = e.currentTarget.textContent?.trim() ?? "";
  if (!text) return;
  const label = document.createElement("div");
  label.textContent = text;
  const style = getComputedStyle(e.currentTarget);
  Object.assign(label.style, {
    position: "fixed",
    top: "-1000px",
    left: "-1000px",
    maxWidth: "240px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    padding: "2px 8px",
    borderRadius: "6px",
    font: style.font,
    color: style.color,
    background: "var(--popover, white)",
    boxShadow: "0 1px 3px rgb(0 0 0 / 0.2)",
  });
  document.body.appendChild(label);
  e.dataTransfer.setDragImage(label, -12, -8);
  requestAnimationFrame(() => label.remove());
};
