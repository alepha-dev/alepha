import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { type PinnedPromptItem, usePinnedPrompts } from "@lore/core/web";
import type { QuestController } from "@lore/plan/api";
import { type LiveQuest, useQuestMutations } from "@lore/plan/web";
import { useAction, useClient } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { Check, Play, UserPlus } from "lucide-react";

export interface LoreQuestActionsProps {
  quest: LiveQuest;
  projectId: number;
  onChanged: () => void;
}

/**
 * What the reader may do next of a quest a bot just filed: take it or give
 * it to a job while nobody holds it, or mark a draft ready.
 */
const LoreQuestActions = (props: LoreQuestActionsProps) => {
  const { tr } = useI18n();
  const { quest, onChanged } = props;
  const { user } = useAuth();
  const questApi = useClient<QuestController>();
  const mutations = useQuestMutations();
  const free = quest.status === "todo" && !quest.acceptedBy && !quest.agentBot;
  const pins = usePinnedPrompts({ enabled: free });
  const id = quest.id;
  const assign = useAction(
    {
      handler: async () => {
        if (id === undefined || !user) return;
        await mutations.assign(id, user.id);
        onChanged();
      },
    },
    [id, user?.id, onChanged],
  );
  const ready = useAction(
    {
      handler: async () => {
        if (id === undefined) return;
        await mutations.ready(id);
        onChanged();
      },
    },
    [id, onChanged],
  );

  if (id === undefined) return null;
  if (quest.status === "draft") {
    return mutations.can.ready ? (
      <Button
        type="button"
        size="xs"
        variant="outlined"
        data-testid="lore-ready"
        loading={ready.loading}
        onClick={() => void ready.run()}
      >
        <Check />
        {tr("assistant.card.lore.ready")}
      </Button>
    ) : null;
  }
  if (!free) return null;

  const item: PinnedPromptItem = {
    type: "quest",
    value: String(quest.number),
    status: quest.status,
  };
  const runs = pins.runs("quest", item);
  const [only] = runs;
  const canAssign = !!user && questApi.assignQuest.can();
  if (!canAssign && !only) return null;
  return (
    <span className="ms-auto flex items-center gap-1.5">
      {canAssign && (
        <Button
          type="button"
          size="xs"
          variant="minimal"
          data-testid="lore-assign"
          loading={assign.loading}
          onClick={() => void assign.run()}
        >
          <UserPlus />
          {tr("quest.view.actions.assignToMe")}
        </Button>
      )}
      {only &&
        (runs.length === 1 ? (
          <Button
            type="button"
            size="xs"
            variant="outlined"
            data-testid="lore-run"
            disabled={only.blocked !== undefined}
            title={only.blocked ?? only.title}
            onClick={only.run}
          >
            <Play />
            {tr("assistant.card.lore.runJob")}
          </Button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="outlined"
                  data-testid="lore-run"
                />
              }
            >
              <Play />
              {tr("assistant.card.lore.runJob")}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {runs.map((run) => (
                <DropdownMenuItem
                  key={run.key}
                  disabled={run.blocked !== undefined}
                  title={run.blocked}
                  onClick={run.run}
                >
                  {run.title}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ))}
      {pins.dialog}
    </span>
  );
};

export default LoreQuestActions;
