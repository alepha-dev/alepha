import {
  Button,
  Input,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useToast,
} from "@alepha/ui";
import { SettingsRow, SettingsSection } from "@alepha/ui/settings";
import { capabilityOption, currentProjectAtom, useRank } from "@lore/core/web";
import { useAction, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { AppController } from "../../../../../api/controllers/AppController.ts";
import { currentInstanceAtom } from "../../../atoms/currentInstanceAtom.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";

/**
 * Follows tag (#Q5853): the tag whose new builds Lore deploys to this copy,
 * as the member who pushed each one.
 *
 * Saving an empty field is the kill switch: the copy stops following, any
 * deploy still owed is dropped, and it keeps what it runs. Below the row,
 * an owed deploy waiting for one in progress, or the reason the last one
 * was blocked.
 *
 * ⚠️ Key this by `instance.id` wherever it is mounted, like
 * `AppSettingsUrl`: the draft is seeded once.
 */
const AppSettingsFollow = () => {
  const { tr } = useI18n();
  const { can } = useRank();
  const toaster = useToast();
  const appApi = useClient<AppController>();

  const [project] = useStore(currentProjectAtom);
  const [instance, setInstance] = useStore(currentInstanceAtom);
  const [instances, setInstances] = useStore(currentInstancesAtom);

  const stored = instance?.followTag ?? "";
  const [draft, setDraft] = useState(stored);

  const saveAction = useAction<[], void>(
    {
      handler: async () => {
        if (!project || !instance) return;
        const tag = draft.trim();
        const updated = await appApi.updateApp({
          params: {
            projectId: project.id,
            app: instance.app,
            env: instance.env,
          },
          body: { followTag: tag || null },
        });
        setInstance(updated);
        setInstances(
          (instances ?? []).map((it) => (it.id === updated.id ? updated : it)),
        );
        setDraft(updated.followTag ?? "");
        toaster.success(
          updated.followTag
            ? tr("app.settings.follow.saved", { args: [updated.followTag] })
            : tr("app.settings.follow.stopped"),
        );
      },
    },
    [appApi, project, instance, instances, draft, toaster, tr],
  );

  // Following a tag means nothing without Deploy, like the target.
  if (!project || !instance || !capabilityOption(project, "ship", "deploy")) {
    return null;
  }

  const canManage = can("app:manage");
  const busy = saveAction.loading;
  const changed = draft.trim() !== stored;

  return (
    <SettingsSection
      id="follow"
      title={tr("app.settings.follow.title")}
      description={tr("app.settings.follow.description")}
    >
      <SettingsRow
        htmlFor="app-settings-follow"
        label={tr("app.settings.follow.label")}
        description={tr("app.settings.follow.rowDescription")}
      >
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <Input
            id="app-settings-follow"
            className="min-w-0 flex-1 sm:w-72"
            value={draft}
            disabled={!canManage || busy}
            placeholder="latest"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && changed) {
                void saveAction.run();
              }
            }}
          />
          {canManage ? (
            <Button
              variant="outlined"
              disabled={!changed}
              loading={busy}
              onClick={() => void saveAction.run()}
            >
              {tr("app.settings.follow.save")}
            </Button>
          ) : (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>
                <Button variant="outlined" disabled>
                  {tr("app.settings.follow.save")}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{tr("app.settings.notAllowed")}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </SettingsRow>
      {instance.followTag && instance.followError ? (
        <div className="px-4 pb-3">
          <div
            role="alert"
            data-testid="app-settings-follow-blocked"
            className="border-warning/40 bg-warning/10 rounded-md border px-3 py-2 text-sm"
          >
            <p className="font-medium">
              {tr("app.settings.follow.blocked", {
                args: [instance.followTag],
              })}
            </p>
            <p className="mt-1 break-words">{instance.followError}</p>
          </div>
        </div>
      ) : instance.followTag && instance.followDueAt ? (
        <p
          data-testid="app-settings-follow-owed"
          className="text-muted-foreground px-4 pb-3 text-sm"
        >
          {tr("app.settings.follow.owed", { args: [instance.followTag] })}
        </p>
      ) : null}
    </SettingsSection>
  );
};

export default AppSettingsFollow;
