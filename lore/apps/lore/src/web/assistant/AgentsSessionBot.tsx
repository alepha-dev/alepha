import { Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { BotAvatar } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

export interface AgentsSessionBotProps {
  name: string;
  sprite?: string;
  /**
   * A built-in's handle.
   */
  builtin?: string;
  /**
   * A job's session, which the project shares; a chat is its member's alone.
   */
  shared: boolean;
}

/**
 * The bot of a session's row (#Q5958): its picture, which names it and says
 * who sees the session, on hover and to a screen reader.
 */
const AgentsSessionBot = (props: AgentsSessionBotProps) => {
  const { tr } = useI18n();
  const audience = props.shared
    ? tr("assistant.session.audience.project")
    : tr("assistant.session.audience.you");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={`${props.name}, ${audience}`}
            data-testid="assistant-rail-bot"
            className="inline-flex size-4 shrink-0"
          />
        }
      >
        <BotAvatar
          name={props.name}
          sprite={props.sprite}
          builtin={props.builtin}
          className="size-4 rounded-[4px]"
        />
      </TooltipTrigger>
      <TooltipContent>
        {props.name} · {audience}
      </TooltipContent>
    </Tooltip>
  );
};

export default AgentsSessionBot;
