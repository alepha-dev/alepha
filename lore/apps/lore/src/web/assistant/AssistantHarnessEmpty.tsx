import { BotAvatar } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

export interface AssistantHarnessEmptyProps {
  /**
   * The bot a new session talks to.
   */
  name: string;
  /**
   * A project bot's pixel sprite.
   */
  sprite?: string;
  /**
   * A built-in's handle, which its picture is drawn by.
   */
  builtin?: string;
}

/**
 * What a new session opens on in Agents mode (#Q5956), right above the
 * message box: the bot's picture and "What should <bot> do?". The questions
 * to start from ({@link AssistantStarters}) sit under the box.
 */
const AssistantHarnessEmpty = (props: AssistantHarnessEmptyProps) => {
  const { tr } = useI18n();
  return (
    <div
      data-testid="assistant-harness-empty"
      className="flex flex-col items-center gap-4 text-center"
    >
      <span aria-hidden className="flex">
        <BotAvatar
          name={props.name}
          sprite={props.sprite}
          builtin={props.builtin}
          className="size-14 rounded-xl text-lg"
        />
      </span>
      <h2 className="text-2xl font-semibold tracking-tight text-balance">
        {tr("assistant.empty.title", { args: [props.name] })}
      </h2>
    </div>
  );
};

export default AssistantHarnessEmpty;
