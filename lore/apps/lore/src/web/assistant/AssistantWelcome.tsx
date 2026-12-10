import type { ReactNode } from "react";

export interface AssistantWelcomeProps {
  /**
   * Who answers: Lore's portrait, or a chat agent's avatar.
   */
  portrait: ReactNode;
  name: string;
  message: string;
  /**
   * `data-testid` of the block.
   */
  testId?: string;
}

/**
 * What a new conversation of the assistant opens on (#Q4883): who answers,
 * their name and a short line, centred in the conversation as a welcome.
 * Lore and a project's chat agent share it, so both read alike; the
 * header keeps its own small picture.
 */
const AssistantWelcome = (props: AssistantWelcomeProps) => {
  return (
    <div
      className="flex flex-col items-center gap-2 px-2 pb-2 text-center"
      data-testid={props.testId ?? "assistant-welcome"}
    >
      <div aria-hidden className="flex justify-center">
        {props.portrait}
      </div>
      <p className="text-base font-medium">{props.name}</p>
      <p className="text-muted-foreground max-w-xs text-sm leading-relaxed">
        {props.message}
      </p>
    </div>
  );
};

export default AssistantWelcome;
