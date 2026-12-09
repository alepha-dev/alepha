import {
  Button,
  Input,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  BookOpen,
  ChevronsDownUp,
  ChevronsUpDown,
  PanelLeftClose,
  Search,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { currentAssignedQuestsAtom } from "../../atoms/currentAssignedQuestsAtom.ts";
import QuestList from "./quest/QuestList.tsx";

export interface QuestLogProps {
  /**
   * Collapses the whole pane to `ProjectQuestLogRail`.
   *
   * A callback rather than this component reading `questLogCollapsedAtom`
   * directly: `ProjectView` owns the layout, and it is the only component that
   * can swap this pane for the rail. Reading the atom here would let the log
   * set a flag that something else has to notice.
   */
  onCollapse: () => void;
}

const QuestLog = (props: QuestLogProps) => {
  const [quests = []] = useStore(currentAssignedQuestsAtom);
  const { tr } = useI18n<I18n, "en">();
  const [searchValue, setSearchValue] = useState<string>("");
  // Global collapse directive — bumped on click. QuestGroup listens to
  // `collapseSignal.version` and snaps its local state to `collapsed`.
  const [collapseSignal, setCollapseSignal] = useState({
    collapsed: false,
    version: 0,
  });

  const filteredQuests = useMemo(() => {
    if (!searchValue.trim()) {
      return quests;
    }
    return quests.filter((quest) =>
      quest.title.toLowerCase().includes(searchValue.toLowerCase().trim()),
    );
  }, [quests, searchValue]);

  // Assigned is not started (#E196): the quests you hold and have not
  // started wait under Up next, below the ones you are working.
  const started = filteredQuests.filter((quest) => !!quest.acceptedAt);
  const upNext = filteredQuests.filter((quest) => !quest.acceptedAt);

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchValue(event.currentTarget.value);
  };

  const handleClearSearch = () => {
    setSearchValue("");
  };

  const toggleAll = () => {
    setCollapseSignal((s) => ({
      collapsed: !s.collapsed,
      version: s.version + 1,
    }));
  };

  return (
    <div className="flex h-full w-full min-w-0 flex-1 flex-col">
      {/* Header: title and count on the left, the two pane actions on the
          right, at the height of the page's own toolbar. */}
      <div className="flex h-11 shrink-0 items-center gap-2 px-3">
        <BookOpen className="text-muted-foreground size-4 shrink-0" />
        <span className="text-sm font-medium">{tr("quest-log.quests")}</span>
        <span className="bg-muted text-muted-foreground rounded-full px-1.5 py-px text-[11px] font-medium tabular-nums">
          {filteredQuests.length}
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="minimal"
                  size="icon"
                  className="text-muted-foreground hover:text-foreground size-7"
                  onClick={toggleAll}
                  aria-label={
                    collapseSignal.collapsed
                      ? tr("quest-log.expand-all")
                      : tr("quest-log.collapse-all")
                  }
                />
              }
            >
              {collapseSignal.collapsed ? (
                <ChevronsUpDown className="size-3.5" />
              ) : (
                <ChevronsDownUp className="size-3.5" />
              )}
            </TooltipTrigger>
            <TooltipContent>
              {collapseSignal.collapsed
                ? tr("quest-log.expand-all")
                : tr("quest-log.collapse-all")}
            </TooltipContent>
          </Tooltip>
          {/* Deliberately NOT a chevron. The button to its left toggles the
              quest GROUPS and is already a double-chevron; a panel icon says
              the subject is the pane itself. */}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="minimal"
                  size="icon"
                  className="text-muted-foreground hover:text-foreground size-7"
                  data-testid="quest-log-collapse"
                  onClick={props.onCollapse}
                  aria-label={tr("quest-log.collapse-panel")}
                />
              }
            >
              <PanelLeftClose className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent>{tr("quest-log.collapse-panel")}</TooltipContent>
          </Tooltip>
        </div>
      </div>
      <div className="shrink-0 px-3 pb-2">
        <div className="relative">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
          <Input
            disabled={quests.length === 0}
            placeholder={tr("quest-log.search")}
            value={searchValue}
            onChange={handleSearchChange}
            className="bg-muted/60 focus-visible:bg-background h-8 rounded-md border-transparent pr-8 pl-8 text-xs shadow-none"
          />
          {searchValue && (
            <Button
              variant="minimal"
              size="icon"
              onClick={handleClearSearch}
              // `inset-y-0 my-auto`, not `-translate-y-1/2`: Button's press
              // nudge writes the same translate and would drop it by half
              // its height (#Q2219).
              className="absolute inset-y-0 right-1 my-auto size-6"
            >
              <X className="size-3.5" />
            </Button>
          )}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto px-2 pb-3">
        {(started.length > 0 || upNext.length === 0) && (
          <QuestList quests={started} collapseSignal={collapseSignal} />
        )}
        {upNext.length > 0 && (
          <div data-testid="quest-log-up-next" className="flex flex-col">
            <div className="text-muted-foreground flex items-center gap-2 px-2 pt-3 pb-1 text-[11px] font-medium tracking-wide uppercase">
              {tr("quest-log.up-next")}
              <span className="tabular-nums">{upNext.length}</span>
            </div>
            <QuestList quests={upNext} collapseSignal={collapseSignal} />
          </div>
        )}
      </div>
    </div>
  );
};

export default QuestLog;
