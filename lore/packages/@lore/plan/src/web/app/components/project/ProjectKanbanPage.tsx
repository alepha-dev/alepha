import { currentProjectAtom } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useEffect } from "react";

import type { KanbanController } from "../../../../api/controllers/KanbanController.ts";
import type { QuestController } from "../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../api/schemas/questResourceSchema.ts";
import { currentAreasAtom } from "../../atoms/currentAreasAtom.ts";
import KanbanBoard from "../kanban/KanbanBoard.tsx";
import KanbanBoardSkeleton from "../kanban/KanbanBoardSkeleton.tsx";
import { preloadQuestView } from "./quest/LazyQuestView.tsx";

/**
 * The Kanban board, the Board view of the Quests page at `/:projectSlug/quests`,
 * shown when `questsViewAtom` says so (`ProjectQuestsView`).
 *
 * It was a *mode* of the Quests page until this route existed — no URL, no
 * sidebar entry, no way to link a card — which is what
 * `ProjectQuestsViewSwitcher` was invented to work around after the 2026-08
 * rename took the board's original entry away. With a real route, the
 * `kanbanView` special case in `ProjectView` collapses into the same
 * machinery that already serves Epics, Folios and Errors.
 *
 * The board is still fetched here rather than in a route loader. `getBoard`
 * returns a different shape than the `project` layout's quest fetch (it
 * drops shelved quests server-side, and keeps drafts for the Draft column),
 * and keeping the fetch
 * in the component is what lets `KanbanBoard` own its own reload — the
 * header's create button bumps `kanbanReloadAtom` and the board refetches
 * without a navigation.
 */
const ProjectKanbanPage = () => {
  const [project] = useStore(currentProjectAtom);
  const [areas] = useStore(currentAreasAtom);
  const kanbanApi = useClient<KanbanController>();
  const questApi = useClient<QuestController>();

  // Every card on this board opens `QuestView` behind a chunk boundary.
  // Fetching that chunk while the board is being read is what keeps the
  // boundary invisible: by the time a card is clicked it is already there.
  useEffect(() => {
    preloadQuestView();
  }, []);

  // The board's first read, a `useQuery` (#E59, #Q2331). Keyless on purpose:
  // `KanbanBoard` seeds its own state from this once and fetches itself from
  // then on, so a cached board handed to a remount would be a stale seed.
  // The answer carries the project it was read for, so a project switch
  // never seeds one project's board with another's cards.
  //
  // A failed read toasts now, and the board still renders, empty, as it did:
  // its own reload is one gesture away.
  const boardQuery = useQuery(
    {
      enabled: !!project,
      handler: async () => ({
        projectId: project?.id,
        quests: (
          await kanbanApi.getBoard({
            params: { projectId: project?.id as number },
          })
        ).quests,
      }),
    },
    [kanbanApi, project?.id],
  );
  // The project's tags, read beside the board under the key the board reads
  // them by (#Q4606): the skeleton draws a Tags slot only when the board
  // will, and the board finds them cached on its first frame. Quiet: the
  // filter offers nothing without them.
  const tags = useQuery(
    {
      key: ["quest-tags", project?.id],
      enabled: !!project?.id,
      handler: () =>
        questApi.listQuestTags({ query: { projectId: project?.id as number } }),
      onError: () => {},
    },
    [questApi, project?.id],
  );
  const quests: QuestResource[] | undefined =
    boardQuery.data?.projectId === project?.id
      ? boardQuery.data?.quests
      : boardQuery.error
        ? NO_QUESTS
        : undefined;

  // The board's shape while the first read is in flight, never a blank
  // page under the tabs.
  if (!project || !quests) {
    // The bar's filters as the board draws them: search, then Areas and
    // Tags when the project has some. Tags still in flight count as there:
    // most projects have some, and they usually land before the board.
    const hasTags = tags.data === undefined || tags.data.length > 0;
    return (
      <KanbanBoardSkeleton
        canManageColumns={kanbanApi.addKanbanColumn.can()}
        filterSlots={1 + ((areas?.length ?? 0) > 0 ? 1 : 0) + (hasTags ? 1 : 0)}
      />
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <KanbanBoard project={project} quests={quests} />
    </div>
  );
};

export default ProjectKanbanPage;

/**
 * The board a failed first read renders: empty, with its own reload one
 * gesture away.
 */
const NO_QUESTS: QuestResource[] = [];
