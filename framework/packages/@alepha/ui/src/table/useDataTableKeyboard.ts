import { useI18n } from "alepha/react/i18n";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";

import type { DataTableKeyboard } from "./dataTableTypes.ts";

export interface UseDataTableKeyboardOptions<T> {
  /**
   * The table's `keyboard` prop. Off when absent or `false`.
   */
  keyboard: boolean | DataTableKeyboard<T> | undefined;
  /**
   * The table's root, where the rows are found in the order they are drawn
   * (groups and folded groups included).
   */
  root: RefObject<HTMLElement | null>;
  data: T[];
  /**
   * One key per row of `data`, index for index.
   */
  rowKeys: string[];
  /**
   * The table's `onRowClick`, what Enter calls.
   */
  onRowClick?: (item: T) => void;
  /**
   * Whether the rows have checkboxes, which X ticks.
   */
  canSelect: boolean;
  /**
   * Whether a given row may be selected with X. Absent means every row.
   */
  isRowSelectable?: (item: T) => boolean;
  toggleRow: (item: T) => void;
}

export interface DataTableKeyHint {
  /**
   * The keys, as the hint draws them.
   */
  keys: string[];
  /**
   * What they do.
   */
  label: string;
}

/**
 * The keyboard row focus of a `DataTable` (its `keyboard` prop): the focused
 * row's key, the setter a row click uses, and the hints the footer lists.
 *
 * The keys listen on the document, since a list page is read without a
 * focused element: the reader opens the page and presses J.
 */
export const useDataTableKeyboard = <T>(
  options: UseDataTableKeyboardOptions<T>,
) => {
  const { tr } = useI18n();
  const enabled = Boolean(options.keyboard);
  const config: DataTableKeyboard<T> =
    typeof options.keyboard === "object" ? options.keyboard : {};
  const [focused, setFocused] = useState<string | undefined>(undefined);

  // A key whose row went away (a new page, a filter, a delete) is no focus.
  const index = focused === undefined ? -1 : options.rowKeys.indexOf(focused);
  const focusedKey = enabled && index >= 0 ? focused : undefined;
  const focusedItem = index >= 0 ? options.data[index] : undefined;

  // Everything the listener reads, current at every key press without
  // subscribing again on each render.
  const latest = useRef({ options, config, focusedKey, focusedItem });
  latest.current = { options, config, focusedKey, focusedItem };

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return;
      }
      if (isTypingTarget(event.target)) return;
      const { options, config, focusedKey, focusedItem } = latest.current;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

      const move = (delta: 1 | -1) => {
        const keys = drawnRowKeys(options.root.current);
        if (keys.length === 0) return;
        const at = focusedKey === undefined ? -1 : keys.indexOf(focusedKey);
        const next =
          at < 0 ? 0 : Math.min(keys.length - 1, Math.max(0, at + delta));
        event.preventDefault();
        setFocused(keys[next]);
      };

      if (key === "j" || key === "ArrowDown") return move(1);
      if (key === "k" || key === "ArrowUp") return move(-1);
      if (focusedItem === undefined || focusedKey === undefined) return;

      if (key === "Enter") {
        // Enter on a focused button or link is that control's own.
        if (isControl(event.target)) return;
        if (options.onRowClick) {
          event.preventDefault();
          options.onRowClick(focusedItem);
          return;
        }
        const link = rowElement(
          options.root.current,
          focusedKey,
        )?.querySelector<HTMLElement>("a[href]");
        if (link) {
          event.preventDefault();
          link.click();
        }
        return;
      }
      if (key === "x") {
        if (!options.canSelect) return;
        if (options.isRowSelectable && !options.isRowSelectable(focusedItem)) {
          return;
        }
        event.preventDefault();
        options.toggleRow(focusedItem);
        return;
      }
      const binding = config.keys?.find(
        (candidate) => candidate.key.toLowerCase() === key.toLowerCase(),
      );
      if (binding) {
        event.preventDefault();
        binding.onKey(focusedItem);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled]);

  // The focused row stays on screen as it moves.
  useEffect(() => {
    if (focusedKey === undefined) return;
    rowElement(options.root.current, focusedKey)?.scrollIntoView?.({
      block: "nearest",
    });
  }, [focusedKey, options.root]);

  // Reported on a change only, not on mount.
  const reported = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (reported.current === focusedKey) return;
    reported.current = focusedKey;
    latest.current.config.onFocusChange?.(latest.current.focusedItem);
  }, [focusedKey]);

  const bindings = config.keys;
  const canSelect = options.canSelect;
  const hints = useMemo((): DataTableKeyHint[] => {
    const list: DataTableKeyHint[] = [
      {
        keys: ["J", "K"],
        label: String(tr("dataTable.keys.move", { default: "Move" })),
      },
      {
        keys: ["Enter"],
        label: String(tr("dataTable.keys.open", { default: "Open" })),
      },
    ];
    if (canSelect) {
      list.push({
        keys: ["X"],
        label: String(tr("dataTable.keys.select", { default: "Select" })),
      });
    }
    for (const binding of bindings ?? []) {
      list.push({ keys: [hintKey(binding.key)], label: binding.label });
    }
    return list;
  }, [bindings, canSelect, tr]);

  return {
    enabled,
    focusedKey,
    focusedItem,
    /**
     * Moves the focus to a row, as a click on it does.
     */
    focusRow: setFocused,
    /**
     * The hints the footer lists, or `undefined` when they are off.
     */
    hints: enabled && config.hints !== false ? hints : undefined,
  };
};

/**
 * The key as a hint draws it: a letter in capitals, a named key as named.
 */
const hintKey = (key: string) => (key.length === 1 ? key.toUpperCase() : key);

/**
 * The keys of the rows on screen, in the order they are drawn, without the
 * rows an optimistic remove is taking off.
 */
const drawnRowKeys = (root: HTMLElement | null): string[] =>
  root
    ? Array.from(
        root.querySelectorAll<HTMLElement>(
          "tbody tr[data-row-key]:not([data-leaving])",
        ),
      ).map((row) => row.dataset.rowKey ?? "")
    : [];

const rowElement = (root: HTMLElement | null, key: string) =>
  root
    ? (Array.from(
        root.querySelectorAll<HTMLElement>("tbody tr[data-row-key]"),
      ).find((row) => row.dataset.rowKey === key) ?? null)
    : null;

/**
 * Whether a key press belongs to what has the focus: a field being typed
 * in, or an open menu, listbox or dialog moving its own selection.
 */
const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return true;
  if (target.isContentEditable) return true;
  return (
    target.closest(
      '[contenteditable=""], [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [role="combobox"]',
    ) !== null
  );
};

/**
 * Whether the target is a control Enter activates by itself.
 */
const isControl = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.closest('button, a[href], [role="button"]') !== null;
