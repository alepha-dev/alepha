import { Avatar, AvatarFallback, AvatarImage, cn } from "@alepha/ui";

import { personaHueOf } from "./personaHue.ts";

export interface PersonaAvatarProps {
  name: string;
  /**
   * The uploaded picture's file (#Q4598). The initials stay underneath,
   * shown while it loads and when it does not.
   */
  fileId?: string;
  className?: string;
}

/**
 * Two letters, always: the first letter of the first two words ("Device
 * Agent" is DA), or the first two letters of a single word ("Camille" is
 * CA), so no avatar shows a lone letter.
 */
const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length >= 2
      ? `${words[0][0]}${words[1][0]}`
      : (words[0] ?? "").slice(0, 2);
  return letters.toUpperCase();
};

/**
 * A persona's avatar (#E153): its two initials in the kit's `Avatar`, the
 * one every member's picture is drawn with, on a hue of its own. A persona
 * has no picture.
 */
const PersonaAvatar = (props: PersonaAvatarProps) => (
  <Avatar className={cn("size-6", props.className)} title={props.name}>
    {props.fileId ? (
      <AvatarImage src={`/api/files/${props.fileId}`} alt={props.name} />
    ) : null}
    <AvatarFallback
      className={cn("text-[10px] font-semibold", personaHueOf(props.name))}
    >
      {initialsOf(props.name)}
    </AvatarFallback>
  </Avatar>
);

export default PersonaAvatar;
