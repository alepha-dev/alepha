import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useToast,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import type { DeployController } from "../../../../../api/controllers/DeployController.ts";
import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";
import type { ArtifactGroup } from "../../../../../api/schemas/artifactGroupSchema.ts";
import AppArtifactsList from "./AppArtifactsList.tsx";

/**
 * A runtime slice `startDeploy` takes.
 */
type DeployRuntime = "node" | "bun" | "workerd" | "static";

export interface AppDeployPickDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  instance: AppInstanceResource;
  /**
   * The runtimes this copy's host runs, from `acceptedRuntimes`, the module
   * the server's gate reads too.
   */
  runnable: string[];
}

/**
 * "Deploy new artifact": the app's builds, each with a Deploy button.
 *
 * ## The build list is `AppArtifactsList`, not a second one
 *
 * `AppArtifactsList` with an `action` slot, so the Deploy tab and the
 * project's artifact pages cannot disagree about column widths or about which
 * digest is short enough.
 *
 * ## ⚠️ The runtime refusal happens HERE, before the call
 *
 * `artifacts` is unique on `(projectId, app, tag, runtime, format)` and an
 * host accepts one runtime and no image at all, so a tag with no ARCHIVE
 * variant this host can run is a deploy that fails at the gate. The button
 * is disabled with the reason on it rather than enabled into a refusal - the
 * server still refuses (#1598, and `DeployService.queue` for the format half),
 * and this is the affordance, not the boundary.
 *
 * ## ⚠️ There is no host picker, and there must not be one
 *
 * The host is a property of the copy, chosen on its Settings tab and
 * resolved server-side (#1205). Only a tag goes on the wire.
 */
const AppDeployPickDialog = (props: AppDeployPickDialogProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const deployApi = useClient<DeployController>();
  // Which tag the label names while the deploy starts. Every deploy button is
  // disabled for that time (busy is dialog-wide); only the clicked one says so.
  const [picked, setPicked] = useState("");

  // The refusal is the server's own words, shown by the root
  // `ActionErrorToaster` (#E59, #Q2329).
  const deployAction = useAction<
    [group: ArtifactGroup, artifactId?: string, runtime?: DeployRuntime],
    void
  >(
    {
      handler: async (_ctx, group, artifactId, runtime) => {
        await deployApi.startDeploy({
          params: {
            projectId: props.projectId,
            instanceId: props.instance.id,
          },
          // ⚠️ A tag, with the archive and the runtime slice picked when
          // the tag offers more than one (#Q5023). No host on the wire, ever.
          body: {
            tag: group.tag,
            ...(artifactId ? { artifactId } : {}),
            ...(runtime ? { runtime } : {}),
          },
        });
        toaster.success(tr("app.deploy.started", { args: [group.tag] }));
        props.onOpenChange(false);
      },
      // The history picks the new run up.
      invalidates: [["app-deployments", props.projectId, props.instance.id]],
    },
    [deployApi, props.projectId, props.instance.id, toaster, tr],
  );

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!deployAction.loading) props.onOpenChange(open);
      }}
    >
      <DialogContent className="sm:max-w-4xl" data-testid="app-deploy-pick">
        <DialogHeader>
          <DialogTitle>{tr("app.deploy.pick")}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[70vh] overflow-auto">
          <AppArtifactsList
            app={props.instance.app}
            action={(group) => {
              // ⚠️ `format === "archive"` is half of this test, not
              // decoration. An image row carries a REAL runtime - Lore's own
              // image is `node` - so a tag whose only node variant is an
              // image would light this button up and the server would refuse
              // the click. And every slice, not the primary (#Q2462): a
              // `node,workerd` archive is deployable to a Cloudflare host.
              const runnableVariants = group.variants.filter(
                (variant) =>
                  variant.format === "archive" &&
                  variant.runtimes.some((runtime) =>
                    props.runnable.includes(runtime),
                  ),
              );
              const usable = runnableVariants.length > 0;
              const imageOnly =
                !usable && group.variants.every((it) => it.format === "image");
              // Every runnable (archive, runtime) pair (#Q5023): two archives,
              // or the slices of one universal archive this host runs
              // (`node + workerd + bun` on a Bay host taking node and bun).
              const choices = runnableVariants.flatMap((variant) =>
                variant.runtimes
                  .filter((runtime) => props.runnable.includes(runtime))
                  .map((runtime) => ({ variant, runtime })),
              );
              // A runtime two archives both offer says which archive.
              const label = (choice: (typeof choices)[number]) =>
                choices.filter((it) => it.runtime === choice.runtime).length > 1
                  ? `${choice.runtime} (${choice.variant.runtimes.join(" + ")})`
                  : choice.runtime;

              if (choices.length > 1) {
                return (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          size="sm"
                          variant="solid"
                          data-testid={`app-deploy-${group.tag}`}
                        />
                      }
                      disabled={deployAction.loading}
                    >
                      {tr("app.deploy.action")}
                      <ChevronDown className="size-3.5" aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {choices.map((choice) => (
                        <DropdownMenuItem
                          key={`${choice.variant.id}:${choice.runtime}`}
                          data-testid={`app-deploy-${group.tag}-${label(choice) === choice.runtime ? choice.runtime : `${choice.runtime}-${choice.variant.id}`}`}
                          onClick={() => {
                            setPicked(group.tag);
                            void deployAction.run(
                              group,
                              choice.variant.id,
                              choice.runtime as DeployRuntime,
                            );
                          }}
                        >
                          {label(choice)}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                );
              }

              return (
                <Button
                  size="sm"
                  variant={usable ? "solid" : "outlined"}
                  disabled={!usable || deployAction.loading}
                  loading={deployAction.loading && picked === group.tag}
                  title={
                    usable
                      ? undefined
                      : imageOnly
                        ? tr("app.deploy.imageOnly")
                        : tr("app.deploy.wrongRuntime", {
                            args: [props.runnable[0]],
                          })
                  }
                  onClick={() => {
                    setPicked(group.tag);
                    void deployAction.run(group, runnableVariants[0]?.id);
                  }}
                  data-testid={`app-deploy-${group.tag}`}
                >
                  {tr("app.deploy.action")}
                </Button>
              );
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default AppDeployPickDialog;
