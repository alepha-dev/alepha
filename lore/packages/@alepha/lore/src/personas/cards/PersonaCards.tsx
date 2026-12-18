import { Button } from "@alepha/ui";
import type { AuthLoginSlotProps } from "@alepha/ui/auth";
import { ControlSelect } from "@alepha/ui/form";
import { z } from "alepha";
import { useStore } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRef } from "react";

import { LORE_PERSONA_PATH } from "../shared/personaPaths.ts";
import { lorePersonaCardsAtom } from "./lorePersonaCardsAtom.ts";
import {
  PersonaAvatar,
  type PersonaAvatarProps,
  PersonaCardColors,
} from "./PersonaAvatar.tsx";
import PersonaCardsIcon from "./PersonaCardsIcon.tsx";

export { PersonaAvatar, type PersonaAvatarProps, PersonaCardColors };

export interface PersonaCardsProps extends AuthLoginSlotProps {}

/**
 * The persona picker of a local build's login page (#Q4600, #Q4694):
 * under the sign-in form, an "or" (or in the group of the external
 * providers, when the card drew one for them) and one button drawn like
 * theirs, "Sign in as a persona", which opens the list of the personas of
 * `LORE_PERSONAS`, each with its picture, name and title. Picking one posts
 * its id to the persona route, which signs it in and lands on the page the
 * visitor was going to; a POST, so another site cannot sign a visitor in
 * with a link.
 *
 * Renders nothing outside `local` mode, where the snapshot is empty.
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
    <div
      data-testid="lore-persona-cards"
      className={props.divided ? "-mt-2 flex flex-col" : "flex flex-col gap-4"}
    >
      {props.divided ? null : (
        <div className="flex items-center gap-3">
          <div className="bg-border h-px flex-1" />
          <span className="text-muted-foreground text-xs">
            {tr("auth.login.or", { default: "OR" })}
          </span>
          <div className="bg-border h-px flex-1" />
        </div>
      )}
      <div data-testid="lore-persona-select">
        <ControlSelect
          input={form.input.persona}
          label=""
          popupClassName="w-(--anchor-width)"
          trigger={
            <Button
              variant="outlined"
              className="relative w-full"
              aria-label={label}
            >
              <PersonaCardsIcon />
              {label}
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="text-muted-foreground absolute end-3 size-3.5"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </Button>
          }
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
