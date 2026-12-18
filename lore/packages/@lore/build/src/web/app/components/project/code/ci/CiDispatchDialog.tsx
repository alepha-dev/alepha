import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  useToast,
} from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Play } from "lucide-react";
import { useState } from "react";

import type { CiRunController } from "../../../../../../api/controllers/CiRunController.ts";
import type { CiPipeline } from "../../../../../../api/schemas/ciPipelineSchema.ts";
import type { CiRunDetail } from "../../../../../../api/schemas/ciRunDetailSchema.ts";

export interface CiDispatchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  repoSlug: string;
  defaultBranch: string;
  pipeline: CiPipeline | null;
  onDispatched: (run: CiRunDetail) => void;
}

/**
 * Manual pipeline dispatch dialog with branch/tag selector and typed input
 * fields matching `pipeline.triggers.dispatch.inputs` (#E231, #Q5508).
 */
export const CiDispatchDialog = (props: CiDispatchDialogProps) => {
  const { tr } = useI18n();
  const toast = useToast();
  const runApi = useClient<CiRunController>();

  const [ref, setRef] = useState(props.defaultBranch);
  const [inputs, setInputs] = useState<Record<string, string | boolean>>(() => {
    const initial: Record<string, string | boolean> = {};
    const defs = props.pipeline?.triggers.dispatch?.inputs ?? {};
    for (const [key, def] of Object.entries(defs)) {
      if (def.default !== undefined) {
        initial[key] = def.default;
      } else if (def.type === "boolean") {
        initial[key] = false;
      } else if (def.type === "choice" && def.options?.length) {
        initial[key] = def.options[0]!;
      } else {
        initial[key] = "";
      }
    }
    return initial;
  });

  const dispatchAction = useAction(
    {
      handler: async () => {
        if (!props.pipeline) return;
        const result = await runApi.dispatchCiPipeline({
          params: {
            projectId: props.projectId,
            slug: props.repoSlug,
            pipelineSlug: props.pipeline.slug,
          },
          body: {
            ref: ref.trim() || props.defaultBranch,
            ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
          },
        });
        toast.success(
          tr("code.ci.dispatch.started", {
            args: [props.pipeline.name, String(result.runNumber)],
          }),
        );
        props.onOpenChange(false);
        props.onDispatched(result);
      },
    },
    [
      props.projectId,
      props.repoSlug,
      props.pipeline,
      props.defaultBranch,
      ref,
      inputs,
    ],
  );

  const inputDefs = Object.entries(
    props.pipeline?.triggers.dispatch?.inputs ?? {},
  );

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {tr("code.ci.dispatch.title", {
              args: [props.pipeline?.name ?? ""],
            })}
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{tr("code.ci.dispatch.ref")}</span>
            <Input
              value={ref}
              onChange={(e) => setRef(e.target.value)}
              placeholder={props.defaultBranch}
            />
          </label>

          {inputDefs.map(([key, def]) => (
            <label key={key} className="flex flex-col gap-1 text-sm">
              <span className="font-medium">
                {key}
                {def.required ? " *" : ""}
              </span>
              {def.description && (
                <span className="text-muted-foreground text-xs">
                  {def.description}
                </span>
              )}
              {def.type === "boolean" ? (
                <input
                  type="checkbox"
                  checked={Boolean(inputs[key])}
                  onChange={(e) =>
                    setInputs((prev) => ({ ...prev, [key]: e.target.checked }))
                  }
                  className="size-4"
                />
              ) : def.type === "choice" && def.options?.length ? (
                <select
                  value={String(inputs[key] ?? def.options[0] ?? "")}
                  onChange={(e) =>
                    setInputs((prev) => ({ ...prev, [key]: e.target.value }))
                  }
                  className="border-input bg-background rounded-md border px-3 py-1.5 text-sm"
                >
                  {def.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  value={String(inputs[key] ?? "")}
                  onChange={(e) =>
                    setInputs((prev) => ({ ...prev, [key]: e.target.value }))
                  }
                />
              )}
            </label>
          ))}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outlined"
            onClick={() => props.onOpenChange(false)}
          >
            {tr("common.cancel")}
          </Button>
          <Button
            type="button"
            loading={dispatchAction.loading}
            onClick={() => dispatchAction.run()}
          >
            <Play className="mr-1.5 size-3.5" />
            {tr("code.ci.dispatch.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
