import { useIsMobile } from "@alepha/ui";
import { useStore } from "alepha/react";

import { questsViewAtom } from "../atoms/questsViewAtom.ts";

/**
 * The view `/quests` is showing: the reader's choice (`questsViewAtom`), and
 * on a phone the List always, since a board of columns is not usable at that
 * width (#Q6086). The choice itself is left alone, so the same reader finds
 * their Board again on a wider screen.
 */
export const useQuestsView = (): "list" | "board" => {
  const [{ view }] = useStore(questsViewAtom);
  const phone = useIsMobile();

  return phone ? "list" : view;
};
