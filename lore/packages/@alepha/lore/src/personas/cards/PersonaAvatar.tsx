import { Avatar, AvatarFallback, AvatarImage } from "@alepha/ui";

import type { LorePersonaCard } from "./lorePersonaCardsAtom.ts";

export interface PersonaAvatarProps {
  persona: LorePersonaCard;
}

/**
 * A persona's picture in the select, or its initials on a colour picked by
 * its number when it has none, or it does not load.
 */
export const PersonaAvatar = (props: PersonaAvatarProps) => (
  <Avatar className="size-7 shrink-0">
    {props.persona.avatar ? (
      <AvatarImage src={props.persona.avatar} alt="" />
    ) : null}
    <AvatarFallback
      className="text-[10px] font-semibold text-white"
      style={{ backgroundColor: PersonaCardColors.of(props.persona.number) }}
    >
      {PersonaCardColors.initials(props.persona.name)}
    </AvatarFallback>
  </Avatar>
);

/**
 * A persona's fallback: initials, on a colour picked by its number so a
 * persona keeps its colour from one visit to the next.
 */
export class PersonaCardColors {
  public static readonly PALETTE = [
    "#b45309",
    "#be185d",
    "#0369a1",
    "#6d28d9",
    "#047857",
    "#c2410c",
    "#4338ca",
    "#0f766e",
  ] as const;

  public static of(number: number): string {
    return PersonaCardColors.PALETTE[
      Math.abs(number) % PersonaCardColors.PALETTE.length
    ] as string;
  }

  public static initials(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const letters =
      words.length >= 2
        ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`
        : (words[0] ?? "").slice(0, 2);
    return letters.toUpperCase();
  }
}

export default PersonaAvatar;
