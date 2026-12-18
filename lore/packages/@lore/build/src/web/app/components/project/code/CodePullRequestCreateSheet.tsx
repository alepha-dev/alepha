import {
  Button,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { useAction, useClient, useQuery } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { CodeBrowserController } from "../../../../../api/controllers/CodeBrowserController.ts";
import type { CodePullRequestController } from "../../../../../api/controllers/CodePullRequestController.ts";
import type { CodePullRequestDetail } from "../../../../../api/schemas/codePullRequestDetailSchema.ts";
import {
  type CodePullRequestCreateFormValues,
  codePullRequestCreateFormSchema,
} from "../../../schemas/codePullRequestCreateFormSchema.ts";

export interface CodePullRequestCreateSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  repoSlug: string;
  defaultBranch: string;
  initialBase?: string;
  initialHead?: string;
  onCreated: (pr: CodePullRequestDetail) => void;
}

/**
 * Slide-over sheet to open a new native Lore pull request (#Q5445): branch
 * selectors for `headRef` and `baseRef`, title, Markdown description, and
 * draft switch.
 */
const CodePullRequestCreateSheet = (props: CodePullRequestCreateSheetProps) => {
  const { tr } = useI18n();
  const codeApi = useClient<CodeBrowserController>();
  const prApi = useClient<CodePullRequestController>();

  const branchesQuery = useQuery(
    {
      enabled: props.open,
      key: ["code-branches", props.projectId, props.repoSlug],
      handler: () =>
        codeApi.listCodeBranches({
          params: { projectId: props.projectId, slug: props.repoSlug },
        }),
    },
    [props.open, props.projectId, props.repoSlug],
  );

  const branches = branchesQuery.data?.branches ?? [];
  const defaultBase = props.initialBase || props.defaultBranch;
  const fallbackHead =
    props.initialHead ||
    branches.find((b) => b.name !== defaultBase)?.name ||
    "";

  const create = useAction<[values: CodePullRequestCreateFormValues], void>(
    {
      handler: async (_ctx, values) => {
        const created = await prApi.createCodePullRequest({
          params: { projectId: props.projectId, slug: props.repoSlug },
          body: {
            headRef: values.headRef,
            baseRef: values.baseRef,
            title: values.title,
            ...(values.body?.trim() ? { body: values.body } : {}),
            ...(values.draft ? { draft: true } : {}),
          },
        });
        props.onOpenChange(false);
        props.onCreated(created);
      },
      invalidates: [["code-pull-requests", props.projectId, props.repoSlug]],
    },
    [
      prApi,
      props.projectId,
      props.repoSlug,
      props.onOpenChange,
      props.onCreated,
    ],
  );

  const form = useForm(
    {
      schema: codePullRequestCreateFormSchema,
      initialValues: {
        headRef: fallbackHead,
        baseRef: defaultBase,
        title: "",
        body: "",
        draft: false,
      },
      handler: async (values) => {
        await create.run(values);
      },
    },
    [props.open, defaultBase, fallbackHead],
  );

  const branchItems = branches.map((b) => ({
    value: b.name,
    label: b.name,
  }));
  if (defaultBase && !branchItems.some((item) => item.value === defaultBase)) {
    branchItems.unshift({ value: defaultBase, label: defaultBase });
  }
  if (
    fallbackHead &&
    !branchItems.some((item) => item.value === fallbackHead)
  ) {
    branchItems.push({ value: fallbackHead, label: fallbackHead });
  }

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-lg"
        data-testid="pr-create-sheet"
      >
        <SheetHeader className="shrink-0">
          <SheetTitle>{tr("code.pr.create.title")}</SheetTitle>
        </SheetHeader>
        <form
          {...form.props}
          className="flex min-h-0 flex-1 flex-col"
          data-testid="pr-create-form"
        >
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Control
                select
                input={form.input.headRef}
                label={tr("code.pr.create.headRef")}
                items={branchItems}
                disabled={create.loading}
                inputProps={{ "data-testid": "pr-create-head" }}
              />
              <Control
                select
                input={form.input.baseRef}
                label={tr("code.pr.create.baseRef")}
                items={branchItems}
                disabled={create.loading}
                inputProps={{ "data-testid": "pr-create-base" }}
              />
            </div>
            <Control
              input={form.input.title}
              label={tr("code.pr.create.prTitle")}
              disabled={create.loading}
              inputProps={{ "data-testid": "pr-create-title" }}
            />
            <Control
              area
              rows={6}
              input={form.input.body}
              label={tr("code.pr.create.body")}
              placeholder={tr("code.pr.create.bodyPlaceholder")}
              disabled={create.loading}
              inputProps={{
                "data-testid": "pr-create-body",
              }}
            />
            <Control
              switch
              input={form.input.draft}
              label={tr("code.pr.create.draft")}
              disabled={create.loading}
              inputProps={{ "data-testid": "pr-create-draft" }}
            />
          </div>
          <div className="chrome flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3">
            <Button
              type="button"
              variant="minimal"
              disabled={create.loading}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("code.pr.create.cancel")}
            </Button>
            <Button
              type="submit"
              loading={create.loading}
              data-testid="pr-create-submit"
            >
              {tr("code.pr.create.submit")}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
};

export default CodePullRequestCreateSheet;
