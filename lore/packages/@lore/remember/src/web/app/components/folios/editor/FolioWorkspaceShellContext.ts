import { createContext } from "react";

import type { FolioInspectorTab } from "./inspector/FolioInspector.tsx";
import type { FolioTreeActions } from "./tree/FolioTree.tsx";
import type { FolioPanesState } from "./useFolioPanes.ts";

/**
 * What the folio workspace's shell hands the document side it frames.
 */
export interface FolioWorkspaceShellValue {
  panes: FolioPanesState;
  inspectorTab: FolioInspectorTab;
  setInspectorTab: (tab: FolioInspectorTab) => void;
  /**
   * Published by `FolioTree` once its model exists; `undefined` before.
   */
  treeActions?: FolioTreeActions;
  /**
   * The document side publishes its own encrypt here, for the tree's menu to
   * run on the folio it is showing (#Q6235). Returns what withdraws it, so
   * the call is an effect's body.
   */
  publishEncrypt: (action: FolioDocumentEncrypt) => () => void;
}

/**
 * The open document's own encrypt, and the folio it is about: only the editor
 * holding a folio can encrypt it without undoing it on its next save.
 */
export interface FolioDocumentEncrypt {
  folioId: string;
  start: () => void;
}

// Context exemption: the value is scoped to one workspace subtree and
// crosses a `NestedView` boundary. `FolioWorkspaceShell` lives in the
// `/folios` layout so the tree and the pane state survive a folio-to-folio
// navigation, which remounts the page below it (#Q2349), and the document
// side rendered by that page reads the shell from here. It holds
// callbacks, which a schema-validated `$atom` cannot carry, and it is one
// value per mounted workspace, not per Alepha container.
export const FolioWorkspaceShellContext = createContext<
  FolioWorkspaceShellValue | undefined
>(undefined);
