import { useQuestsView } from "../../hooks/useQuestsView.ts";
import ProjectKanbanPage from "./ProjectKanbanPage.tsx";
import ProjectQuestsTable from "./ProjectQuestsTable.tsx";

/**
 * The body of `/quests`: the quests table or the board, whichever the
 * reader last chose on the List | Board switch, and on a phone the table always
 * (`useQuestsView`).
 *
 * Both views live on the one route, so the URL, the breadcrumb and the
 * sidebar entry stay the same whichever is showing. The table's URL filters
 * (`?status=`, `?tag=`, ...) only apply to the List.
 */
const ProjectQuestsView = () => {
  const view = useQuestsView();

  return view === "board" ? <ProjectKanbanPage /> : <ProjectQuestsTable />;
};

export default ProjectQuestsView;
