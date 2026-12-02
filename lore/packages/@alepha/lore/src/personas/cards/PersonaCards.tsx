import { Avatar, AvatarFallback, AvatarImage } from "@alepha/ui";
import type { AuthLoginSlotProps } from "@alepha/ui/auth";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useStore } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRef } from "react";

import { LORE_PERSONA_PATH } from "../shared/personaPaths.ts";
import type { LorePersonaCard } from "./lorePersonaCardsAtom.ts";
import { lorePersonaCardsAtom } from "./lorePersonaCardsAtom.ts";

export interface PersonaCardsProps extends AuthLoginSlotProps {}

/**
 * The persona picker of a public demo copy's login page (#Q4600, #Q4694):
 * under the sign-in form, an "or" and one select of the personas of
 * `LORE_PERSONAS`, each with its picture, name and title. Picking one posts
 * its id to the persona route, which signs it in and lands on the page the
 * visitor was going to; a POST, so another site cannot sign a visitor in
 * with a link.
 *
 * Renders nothing outside `public` mode, where the snapshot is empty.
 */
const PersonaCards = (props: PersonaCardsProps) => {
  const { tr } = useI18n<any, any>();
  const [cards] = useStore(lorePersonaCardsAtom);
  const personas = cards?.personas ?? [];
  const post = useRef<HTMLFormElement>(null);
  const picked = useRef<HTMLInputElement>(null);
  const form = useForm(
    {
      schema: z.object({ persona: z.text().optional() }),
      handler: () => {},
      onChange: (key, value) => {
        if (key !== "persona" || !value || !post.current || !picked.current) {
          return;
        }
        picked.current.value = String(value);
        post.current.requestSubmit();
      },
    },
    [],
  );

  if (personas.length === 0) return null;

  const label = tr("lore.personas.cards.title", {
    default: "Sign in as a persona",
  });

  return (
    <div data-testid="lore-persona-cards" className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <div className="bg-border h-px flex-1" />
        <span className="text-muted-foreground text-xs">
          {tr("auth.login.or", { default: "OR" })}
        </span>
        <div className="bg-border h-px flex-1" />
      </div>
      <div data-testid="lore-persona-select">
        <Control
          input={form.input.persona}
          label={label}
          placeholder={tr("lore.personas.cards.placeholder", {
            default: "Choose a persona",
          })}
          icon={null}
          items={personas.map((persona) => ({
            value: persona.id,
            label: persona.name,
            description: persona.title || undefined,
            icon: <PersonaAvatar persona={persona} />,
          }))}
        />
      </div>
      <form
        ref={post}
        method="post"
        action={LORE_PERSONA_PATH}
        className="hidden"
      >
        <input ref={picked} type="hidden" name="persona" defaultValue="" />
        <input type="hidden" name="redirect" value={props.redirect} />
      </form>
    </div>
  );
};

export default PersonaCards;

/**
 * A persona's picture in the select, or its initials on a colour picked by
 * its number when it has none, or it does not load.
 */
export const PersonaAvatar = (props: { persona: LorePersonaCard }) => (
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
