import { useMemberFeed } from "@lore/core/web";

import {
  FOLIO_CHANGED,
  type FolioChangedFrame,
} from "../../../../api/schemas/folioChangedFrame.ts";

/**
 * Folio changes of one project, pushed by the server when they happen
 * (#Q5959). `onChange` gets `undefined` on a resync, when anything may have
 * changed while the socket was down.
 *
 * A frame says that something changed and nothing more: read it again, with
 * {@link useCoalescedRead} so a burst of writes is one read.
 */
export const useFolioChanged = (
  projectId: number | undefined,
  onChange: (frame: FolioChangedFrame | undefined) => void,
): void => {
  useMemberFeed<FolioChangedFrame>(
    FOLIO_CHANGED,
    (frame) => {
      if (frame.projectId === projectId) onChange(frame);
    },
    () => {
      if (projectId !== undefined) onChange(undefined);
    },
  );
};
