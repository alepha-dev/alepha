import { useAction, useClient } from "alepha/react";

import type { PersonaController } from "../../../../api/controllers/PersonaController.ts";
import type { PersonaAppCopy } from "../../../../api/schemas/personaInsightSchemas.ts";

/**
 * Open as (#Q4599): opens the persona's app copy in a new tab, signed in as
 * the persona when its copy allows it (a ticket minted on the click, valid
 * about 60 seconds, once), else at its bare address.
 *
 * The tab is opened on the click itself, then sent to the ticket URL: a tab
 * opened after an awaited request is a popup the browser blocks. A plain
 * function rather than a query: every click is a new ticket.
 */
export const usePersonaOpenAs = (
  projectId: number,
  number: number,
  copy: PersonaAppCopy | undefined,
) => {
  const personaApi = useClient<PersonaController>();
  const open = useAction<[tab: Window | null], void>(
    {
      handler: async (_ctx, tab) => {
        if (!copy?.url) return;
        try {
          const ticket = await personaApi.signInAsPersona({
            params: { projectId, number },
            body: {},
          });
          if (tab) tab.location.href = ticket.url;
        } catch (error) {
          tab?.close();
          throw error;
        }
      },
    },
    [personaApi, projectId, number, copy?.url, copy?.signIn],
  );
  return {
    loading: open.loading,
    run: () => {
      // Not signed in: the bare address, as Open as always opened it.
      if (copy?.url && !copy.signIn) {
        window.open(copy.url, "_blank", "noopener,noreferrer");
        return Promise.resolve();
      }
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      return open.run(tab);
    },
  };
};
