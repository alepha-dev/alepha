import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useDialog,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useAction, useClient } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { AlertTriangle, GitMerge } from "lucide-react";

import type { CodePullRequestController } from "../../../../../api/controllers/CodePullRequestController.ts";
import type { CodeMergeStrategy } from "../../../../../api/schemas/codeMergeStrategySchema.ts";
import type { CodePullRequestDetail } from "../../../../../api/schemas/codePullRequestDetailSchema.ts";
import {
  type CodePullRequestMergeFormValues,
  codePullRequestMergeFormSchema,
} from "../../../schemas/codePullRequestMergeFormSchema.ts";

export interface CodePullRequestMergeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  repoSlug: string;
  pr: CodePullRequestDetail;
  onMerged: () => void;
}

/**
 * Dialog for merging an open Lore pull request via fast-forward or squash
 * (#Q5445), with optional branch deletion, warning banner when checks are
 * pending/failing, and `useDialog()` confirmation.
 */
const CodePullRequestMergeDialog = (props: CodePullRequestMergeDialogProps) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const prApi = useClient<CodePullRequestController>();

  const defaultStrategy: CodeMergeStrategy =
    props.pr.mergeableState === "behind" ? "squash" : "ff";

  const merge = useAction<[values: CodePullRequestMergeFormValues], void>(
    {
      handler: async (_ctx, values) => {
        const confirmed = await dialog.confirm({
          title: tr("code.pr.merge.confirmTitle"),
          description: tr("code.pr.merge.confirmDescription", {
            args: [props.pr.headRef, props.pr.baseRef],
          }),
          confirmLabel: tr("code.pr.merge.confirm"),
        });
        if (!confirmed) return;
        const squashTitle = values.commitTitle?.trim() ?? "";
        const squashBody = values.commitMessage?.trim() ?? "";
        const combinedMessage =
          values.strategy === "squash"
            ? squashTitle && squashBody
              ? `${squashTitle}\n\n${squashBody}`
              : squashTitle || squashBody || undefined
            : undefined;
        await prApi.mergeCodePullRequest({
          params: {
            projectId: props.projectId,
            slug: props.repoSlug,
            number: props.pr.number,
          },
          body: {
            strategy: values.strategy,
            expectedHeadSha: props.pr.headSha,
            deleteBranch: values.deleteBranch === true,
            ...(combinedMessage ? { commitMessage: combinedMessage } : {}),
          },
        });
        props.onOpenChange(false);
        props.onMerged();
      },
    },
    [
      prApi,
      dialog,
      props.projectId,
      props.repoSlug,
      props.pr.number,
      props.pr.headRef,
      props.pr.baseRef,
      props.pr.headSha,
      props.onOpenChange,
      props.onMerged,
      tr,
    ],
  );

  const form = useForm(
    {
      schema: codePullRequestMergeFormSchema,
      initialValues: {
        strategy: defaultStrategy,
        commitTitle: `${props.pr.title} (#${props.pr.number})`,
        commitMessage: "",
        deleteBranch: false,
      },
      handler: async (values) => {
        await merge.run(values);
      },
    },
    [props.open, defaultStrategy, props.pr.title, props.pr.number],
  );

  const formValues = useFormValues(form);
  const strategy = (formValues.strategy ??
    defaultStrategy) as CodeMergeStrategy;

  const checksWarn =
    props.pr.checks === "pending" || props.pr.checks === "failing";

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="pr-merge-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr("code.pr.merge.title", { args: [String(props.pr.number)] })}
          </DialogTitle>
        </DialogHeader>
        <form
          {...form.props}
          className="flex flex-col gap-4"
          data-testid="pr-merge-form"
        >
          {checksWarn && (
            <div
              className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
              data-testid="pr-merge-checks-warning"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {tr("code.pr.merge.checksWarning", {
                  args: [props.pr.checks],
                })}
              </span>
            </div>
          )}
          <Control
            select
            input={form.input.strategy}
            label={tr("code.pr.merge.strategy")}
            items={[
              { value: "ff", label: tr("code.pr.merge.strategy.ff") },
              { value: "squash", label: tr("code.pr.merge.strategy.squash") },
            ]}
            disabled={merge.loading}
            inputProps={{ "data-testid": "pr-merge-strategy" }}
          />
          {strategy === "squash" && (
            <>
              <Control
                input={form.input.commitTitle}
                label={tr("code.pr.merge.commitTitle")}
                disabled={merge.loading}
                inputProps={{ "data-testid": "pr-merge-commit-title" }}
              />
              <Control
                area
                rows={3}
                input={form.input.commitMessage}
                label={tr("code.pr.merge.commitMessage")}
                disabled={merge.loading}
                inputProps={{
                  "data-testid": "pr-merge-commit-message",
                }}
              />
            </>
          )}
          <Control
            switch
            input={form.input.deleteBranch}
            label={tr("code.pr.merge.deleteBranch", {
              args: [props.pr.headRef],
            })}
            disabled={merge.loading}
            inputProps={{ "data-testid": "pr-merge-delete-branch" }}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="minimal"
              disabled={merge.loading}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("code.pr.action.cancel")}
            </Button>
            <Button
              type="submit"
              loading={merge.loading}
              data-testid="pr-merge-submit"
            >
              <GitMerge className="size-4" />
              {tr("code.pr.action.merge")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default CodePullRequestMergeDialog;
