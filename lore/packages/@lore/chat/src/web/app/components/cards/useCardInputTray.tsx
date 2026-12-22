import type { ComposerTrayContext } from "@lore/core/web";

import CardInputTray from "./CardInputTray.tsx";

/**
 * `ComposerTrayRegistry` entry of the input cards (#Q5923): nothing unless
 * the conversation's room holds one open for the reader.
 */
export const useCardInputTray = (context: ComposerTrayContext) => {
  if (!context.roomId || !context.cards?.length) return null;
  return (
    <CardInputTray
      projectId={context.projectId}
      roomId={context.roomId}
      cards={context.cards}
    />
  );
};
