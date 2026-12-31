import type { AssistantSessionResource } from "@lore/chat/schemas";
import { NestedView, useRouterState } from "alepha/react/router";

import AgentsPage from "./AgentsPage.tsx";

/**
 * The one page behind every Agents URL (#Q5956). The router remounts a page
 * whose URL param changes, and the first message of a new session replaces
 * `/sessions/new` with `/sessions/:conversationId`: drawn by the layout above
 * both, the conversation and its message box stay the same elements, so a
 * draft, its files, the focus and the box's glide survive. The pages under it
 * only load; one that failed draws its error here instead.
 */
const AgentsLayout = () => {
  const page = useRouterState().layers.at(-1);
  if (page?.error) return <NestedView />;
  const session = page?.props?.session as AssistantSessionResource | undefined;
  return <AgentsPage {...(session ? { session } : {})} />;
};

export default AgentsLayout;
