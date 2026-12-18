import { Button } from "@alepha/ui";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ExternalLink } from "lucide-react";

import type { PersonaInsightController } from "../../../../api/controllers/PersonaInsightController.ts";
import type { PersonaAppCopy } from "../../../../api/schemas/personaInsightSchemas.ts";
import type { PersonaResource } from "../../../../api/schemas/personaResourceSchema.ts";
import { usePersonaOpenAs } from "./usePersonaOpenAs.ts";

export interface PersonaOpenAsButtonProps {
  persona: PersonaResource;
  /**
   * Preloaded app-copy resolution from a batched project lookup (#Q5605).
   * Pass `null` while the parent's batch query is still loading (or resolved
   * to nothing) to suppress the standalone per-card query; omit (`undefined`)
   * only when mounted standalone.
   */
  appCopy?: PersonaAppCopy | null;
  className?: string;
}

/**
 * Open as, on a persona card: opens the persona's app copy in a new tab,
 * signed in as the persona when the copy allows it (#Q4599), as the persona
 * page's button does, under the same query key so the two share one answer.
 * Disabled on a production copy whose persona sign-in was not confirmed;
 * absent while the persona has no app copy to open.
 */
const PersonaOpenAsButton = (props: PersonaOpenAsButtonProps) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const insightApi = useClient<PersonaInsightController>();
  const projectId = project?.id ?? 0;
  const persona = props.persona;
  const preloaded = props.appCopy !== undefined;
  const hasAppEnv = Boolean(persona.environmentApp && persona.environmentEnv);
  const appCopy = useQuery<PersonaAppCopy>(
    {
      key: [
        "persona-app-copy",
        projectId,
        persona.number,
        persona.environmentApp ?? "",
        persona.environmentEnv ?? "",
      ],
      enabled: !preloaded && projectId > 0 && hasAppEnv,
      handler: async () =>
        await insightApi.getPersonaAppCopy({
          params: { projectId, number: persona.number },
        }),
    },
    [
      insightApi,
      projectId,
      persona.number,
      persona.environmentApp,
      persona.environmentEnv,
      preloaded,
      hasAppEnv,
    ],
  );
  const copy = preloaded ? (props.appCopy ?? undefined) : appCopy.data;
  const openAs = usePersonaOpenAs(projectId, persona.number, copy);
  if (copy?.state !== "ready" && copy?.state !== "production") return null;
  const url = copy.state === "ready" ? copy.url : undefined;
  return (
    <Button
      variant="outlined"
      className={props.className}
      disabled={!url}
      loading={openAs.loading}
      title={
        !url
          ? (copy.reason ?? tr("requirements.persona.openAs.production"))
          : copy.signIn
            ? tr("requirements.persona.openAs.help")
            : `${tr("requirements.persona.openAs.unsigned")} ${copy.reason ?? ""}`.trim()
      }
      onClick={() => void openAs.run()}
    >
      <ExternalLink className="size-4" />
      {tr("requirements.persona.card.openAs")}
    </Button>
  );
};

export default PersonaOpenAsButton;
