import type { ChatAssistantController } from "@lore/chat/api";
import {
  currentProjectAtom,
  ProjectLoaderRegistry,
  sideRead,
} from "@lore/core/web";
import { $inject, Alepha } from "alepha";
import { QueryCache } from "alepha/react";
import { $client } from "alepha/server/links";

import { assistantStatusAtom } from "./assistantOpenAtom.ts";
import { assistantStatusKey } from "./assistantStatusKey.ts";

/**
 * The assistant's part of opening a project (#Q6836): whether a bot answers
 * here, which the sidebar's Bots tab waits for when Prompts is off.
 *
 * A side read (#Q5153): the page never waits on it, since it once held the
 * dashboard for 240 ms. A server render awaits every side read, so there it
 * is left to the browser, whose panel asks as it mounts. It goes through the query cache under the key
 * `useAssistantStatus` reads, so the panel and the header's button join this
 * request instead of sending theirs.
 */
export class AssistantProjectLoader {
  protected readonly alepha = $inject(Alepha);
  protected readonly loaders = $inject(ProjectLoaderRegistry);
  protected readonly queries = $inject(QueryCache);
  protected readonly api = $client<ChatAssistantController>();

  constructor() {
    this.loaders.register({
      key: "assistant",
      order: 60,
      load: async () => () => {},
      deferred: async ({ id: projectId }) => {
        if (!this.alepha.isBrowser()) return () => {};
        const key = assistantStatusKey(projectId);
        const generation = this.queries.generation(key);
        const status = await this.queries.dedupe(key, () =>
          this.api.getAssistantStatus({ params: { projectId } }, sideRead),
        );
        return () => {
          // Asked again since: that answer is the one to keep.
          if (this.queries.generation(key) !== generation) return;
          this.queries.set(key, status);
          this.alepha.store.set(assistantStatusAtom, {
            projectId,
            enabled: status.enabled,
            allowed: status.allowed,
            jobsEnabled: Boolean(status.jobsEnabled),
            jobsAllowed: Boolean(status.jobsAllowed),
          });
        };
      },
      // Another project opened meanwhile keeps its own.
      leave: () => {
        if (!this.alepha.store.get(currentProjectAtom)) {
          this.alepha.store.set(assistantStatusAtom, undefined);
        }
      },
    });
  }
}
