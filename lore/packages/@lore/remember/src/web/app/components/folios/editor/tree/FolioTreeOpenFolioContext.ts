import { createContext } from "react";

/**
 * The folio open in the document pane, as a row's menu needs it.
 */
export interface FolioTreeOpenFolio {
  id?: string;
  /**
   * Starts the editor's own encrypt. Absent when no editor can answer.
   */
  encrypt?: () => void;
}

// Context exemption: the value is scoped to one tree and holds a callback,
// which a schema-validated `$atom` cannot carry. A prop would not do: the rows
// are memoised and build their menu as they draw, so a menu given the open
// folio by prop keeps the one of its row's last draw (#Q6235).
export const FolioTreeOpenFolioContext = createContext<FolioTreeOpenFolio>({});
