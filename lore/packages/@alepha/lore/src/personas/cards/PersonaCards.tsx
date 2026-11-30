import { Input } from "@alepha/ui";
import type { AuthLoginSlotProps } from "@alepha/ui/auth";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useMemo, useState } from "react";

import { LORE_PERSONA_PATH } from "../shared/personaPaths.ts";
import type { LorePersonaCard } from "./lorePersonaCardsAtom.ts";
import { lorePersonaCardsAtom } from "./lorePersonaCardsAtom.ts";
import PersonaCard from "./PersonaCard.tsx";

export interface PersonaCardsProps extends AuthLoginSlotProps {}

/**
 * Persona cards on a public demo copy's login page (#Q4600): one per persona
 * of `LORE_PERSONAS`, grouped by role, with a search past 12. A card is a
 * form that posts the persona's id to the persona route, which signs it in
 * and lands on the page the visitor was going to; a POST, so another site
 * cannot sign a visitor in with a link.
 *
 * Renders nothing outside `public` mode, where the snapshot is empty.
 */
const PersonaCards = (props: PersonaCardsProps) => {
  const { tr } = useI18n<any, any>();
  const [cards] = useStore(lorePersonaCardsAtom);
  const [query, setQuery] = useState("");
  const personas = cards?.personas ?? [];

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const shown = needle
      ? personas.filter((it) =>
          [it.name, it.title, it.role]
            .filter(Boolean)
            .some((text) => String(text).toLowerCase().includes(needle)),
        )
      : personas;
    const byRole = new Map<string, LorePersonaCard[]>();
    for (const persona of shown) {
      const key = persona.role ?? "";
      byRole.set(key, [...(byRole.get(key) ?? []), persona]);
    }
    return [...byRole.entries()];
  }, [personas, query]);

  if (personas.length === 0) return null;

  return (
    <section
      data-testid="lore-persona-cards"
      aria-label={tr("lore.personas.cards.title", {
        default: "Sign in as a demo persona",
      })}
      className="flex w-full flex-col gap-3"
    >
      <h3 className="text-muted-foreground text-center text-sm font-medium">
        {tr("lore.personas.cards.title", {
          default: "Sign in as a demo persona",
        })}
      </h3>
      {personas.length > 12 ? (
        <Input
          type="search"
          value={query}
          placeholder={tr("lore.personas.cards.search", {
            default: "Search personas",
          })}
          aria-label={tr("lore.personas.cards.search", {
            default: "Search personas",
          })}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      ) : null}
      {groups.map(([role, list]) => (
        <div key={role} className="flex flex-col gap-2">
          {groups.length > 1 && role ? (
            <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {role}
            </span>
          ) : null}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {list.map((persona) => (
              <PersonaCard
                key={persona.id}
                persona={persona}
                action={LORE_PERSONA_PATH}
                redirect={props.redirect}
                showRole={groups.length < 2}
              />
            ))}
          </div>
        </div>
      ))}
    </section>
  );
};

export default PersonaCards;
