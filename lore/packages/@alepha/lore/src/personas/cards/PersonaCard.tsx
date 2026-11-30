import { Avatar, AvatarFallback, AvatarImage, Badge } from "@alepha/ui";

import type { LorePersonaCard } from "./lorePersonaCardsAtom.ts";

export interface PersonaCardProps {
  persona: LorePersonaCard;
  /**
   * The persona route the card posts to.
   */
  action: string;
  redirect: string;
  /**
   * Show the role on the card: off when the cards are grouped by role,
   * whose header already says it.
   */
  showRole?: boolean;
}

/**
 * One persona on the login page (#Q4600): its picture (initials and a colour
 * from its number when there is none, or it does not load), name, title and
 * role. The whole card is the submit button of a form that posts its id.
 */
const PersonaCard = (props: PersonaCardProps) => {
  const persona = props.persona;
  return (
    <form method="post" action={props.action} className="contents">
      <input type="hidden" name="persona" value={persona.id} />
      <input type="hidden" name="redirect" value={props.redirect} />
      <button
        type="submit"
        data-testid="lore-persona-card"
        className="bg-card hover:bg-hover-weak flex w-full items-center gap-3 rounded-lg border p-3 text-start transition-colors"
      >
        <Avatar className="size-10 shrink-0">
          {persona.avatar ? (
            <AvatarImage src={persona.avatar} alt={persona.name} />
          ) : null}
          <AvatarFallback
            className="text-xs font-semibold text-white"
            style={{ backgroundColor: PersonaCardColors.of(persona.number) }}
          >
            {PersonaCardColors.initials(persona.name)}
          </AvatarFallback>
        </Avatar>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-medium">{persona.name}</span>
          {persona.title ? (
            <span className="text-muted-foreground truncate text-xs">
              {persona.title}
            </span>
          ) : null}
          {props.showRole && persona.role ? (
            <Badge variant="tint" className="self-start">
              {persona.role}
            </Badge>
          ) : null}
        </span>
      </button>
    </form>
  );
};

export default PersonaCard;

/**
 * A card's fallback: initials, on a colour picked by the persona's number so
 * a persona keeps its colour from one visit to the next.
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
