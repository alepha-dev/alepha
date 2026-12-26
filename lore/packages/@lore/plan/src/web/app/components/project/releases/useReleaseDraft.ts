import { useToast } from "@alepha/ui";
import { formatReference } from "@lore/core/web";
import { useAction, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { ReleaseController } from "../../../../../api/controllers/ReleaseController.ts";
import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";

/**
 * Open a draft release, or put an open one back to draft (#Q6382).
 *
 * A hook for the reason `useSetDefaultRelease` is one: the Releases table's
 * row menu and the release page's plate offer the same act.
 *
 * Neither way confirms: each is undone by the other, and opening readies
 * nothing, since the quests and epics inside stay drafts. A refusal is the
 * server's sentence, naming what is in the way, toasted by the root
 * `ActionErrorToaster`.
 */
export const useReleaseDraft = (): ReleaseDraft => {
  const releaseApi = useClient<ReleaseController>();
  const { tr } = useI18n();
  const toaster = useToast();
  const [, setReleases] = useStore(currentReleasesAtom);

  const setAction = useAction<
    [release: ReleaseResource, draft: boolean],
    boolean
  >(
    {
      handler: async (_ctx, release, draft) => {
        await releaseApi.updateRelease({
          params: { id: release.id },
          body: { draft },
        });
        toaster.success(
          tr(draft ? "release.draft.drafted" : "release.draft.opened", {
            args: [release.tag ?? formatReference("release", release.number)],
          }),
        );
        // The pickers and the status bar read the atom.
        setReleases(
          await releaseApi.getReleases({
            params: { projectId: release.projectId },
          }),
        );
        return true;
      },
    },
    [releaseApi, toaster, tr],
  );

  return {
    can: releaseApi.updateRelease.can(),
    busy: setAction.loading,
    set: async (release, draft) => {
      const result = await setAction.run(release, draft);
      return result.ok ? result.value : undefined;
    },
  };
};

export interface ReleaseDraft {
  /**
   * Whether this rank may change a release. Hide the control when false.
   */
  can: boolean;
  /**
   * True while a change runs: a second one made meanwhile is dropped.
   */
  busy: boolean;
  /**
   * `true` when it happened, `undefined` when the server refused.
   */
  set: (
    release: ReleaseResource,
    draft: boolean,
  ) => Promise<boolean | undefined>;
}
