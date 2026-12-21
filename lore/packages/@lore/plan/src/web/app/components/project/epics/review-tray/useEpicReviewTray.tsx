import type { ComposerTrayContext } from "@lore/core/web";

import EpicReviewTray from "./EpicReviewTray.tsx";

/**
 * `ComposerTrayRegistry` entry of the review tray (#Q5880): one tray per
 * epic the conversation is about, each drawing nothing unless its review
 * has an open item this member may answer.
 */
export const useEpicReviewTray = (context: ComposerTrayContext) => {
  if (context.epicNumbers.length === 0) return null;
  return (
    <>
      {context.epicNumbers.map((number) => (
        <EpicReviewTray
          key={number}
          projectId={context.projectId}
          epicNumber={number}
          {...(context.send ? { send: context.send } : {})}
        />
      ))}
    </>
  );
};
