import type { SignedBot } from "../../../../api/schemas/signedBotSchema.ts";
import { BotAuthorCard } from "./BotAuthorCard.tsx";
import { ProjectUserCard } from "./ProjectUserCard.tsx";
import type { ProjectUser } from "./useProjectUsers.ts";

export interface ProjectAuthorProps {
  /**
   * The account's name, or what stands in for one that is gone.
   */
  name: string;
  /**
   * The account, from `useProjectUsers`: its name opens its card. Absent,
   * the name is plain text.
   */
  user?: ProjectUser;
  /**
   * The bot that acted with the account's rights, as the server answered it:
   * drawn in the account's place, which its card then names.
   */
  bot?: SignedBot;
  /**
   * Classes of the name, trigger or plain text.
   */
  className?: string;
  stopPropagation?: boolean;
}

/**
 * Who made a write, as a name (#E251): a person with `ProjectUserCard`, or
 * the bot that acted for them with `BotAuthorCard`. Every feed that prints an
 * author prints it through this.
 */
export const ProjectAuthor = (props: ProjectAuthorProps) => {
  if (props.bot) {
    return (
      <BotAuthorCard
        bot={props.bot}
        member={props.name}
        triggerClassName={props.className}
        stopPropagation={props.stopPropagation}
      >
        {props.bot.name}
      </BotAuthorCard>
    );
  }
  if (props.user) {
    return (
      <ProjectUserCard
        user={props.user}
        triggerClassName={props.className}
        stopPropagation={props.stopPropagation}
      >
        {props.name}
      </ProjectUserCard>
    );
  }
  return <span className={props.className}>{props.name}</span>;
};
