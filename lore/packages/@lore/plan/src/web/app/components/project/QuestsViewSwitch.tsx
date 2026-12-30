import { Segmented } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { questsViewAtom } from "../../atoms/questsViewAtom.ts";

/**
 * The Quests page's two views, List and Board, as a switch in the project
 * header after the breadcrumb (#Q6660): two views of one thing need no tab
 * row, and the page below keeps its whole height. Drawn as the sidebar's mode
 * switch is: no frame, no icons.
 *
 * Both are `/quests`: the switch swaps the body in place and remembers the
 * choice in `questsViewAtom`, a cookie, so the page reopens on the view last
 * used. The board was a route of its own (`/quests/board`) before.
 *
 * ⚠️ Never a `?view=` param. Its write-back to the URL bounced the reader
 * back to the page on the way out of it (#156). The cookie is written by a
 * click only.
 *
 * On a phone there is one view, the List (`useQuestsView`), so no switch. It
 * is hidden in CSS rather than left out: the server cannot tell a phone, and
 * would draw it for a frame.
 */
const QuestsViewSwitch = () => {
  const { tr } = useI18n();
  const [{ view }, setView] = useStore(questsViewAtom);
  return (
    <Segmented
      size="sm"
      tone="neutral"
      variant="ghost"
      data-testid="quests-view-switch"
      aria-label={tr("quests.view.label")}
      className="ms-3 shrink-0 max-md:hidden"
      value={view}
      onChange={(key) => setView({ view: key === "board" ? "board" : "list" })}
      options={[
        {
          value: "list",
          label: tr("quests.view.list"),
        },
        {
          value: "board",
          label: tr("quests.view.board"),
        },
      ]}
    />
  );
};

export default QuestsViewSwitch;
