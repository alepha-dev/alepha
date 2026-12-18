import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import type { Infer } from "alepha";
import { useAction, useClient } from "alepha/react";
import { useForm } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { GitRepositoryController } from "../../../../../api/controllers/GitRepositoryController.ts";
import { gitRepositoryCreateSchema } from "../../../../../api/schemas/gitRepositoryCreateSchema.ts";
import type { gitRepositorySchema } from "../../../../../api/schemas/gitRepositorySchema.ts";

export interface CodeRepositoryCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  projectSlug: string;
  /**
   * Suggested slug pre-filled when creating a repository (e.g. `project.slug`
   * when the project has none yet, empty when adding another).
   */
  defaultSlug?: string;
  onCreated: (repository: Infer<typeof gitRepositorySchema>) => void;
}

/**
 * Dialog for creating a Lore-hosted git repository from the browser (#Q5629).
 */
const CodeRepositoryCreateDialog = (props: CodeRepositoryCreateDialogProps) => {
  const { tr } = useI18n();
  const repoApi = useClient<GitRepositoryController>();

  const create = useAction<
    [values: Infer<typeof gitRepositoryCreateSchema>],
    void
  >(
    {
      handler: async (_ctx, values) => {
        const created = await repoApi.createGitRepository({
          params: { projectId: props.projectId },
          body: {
            slug: values.slug.trim(),
            ...(values.defaultBranch?.trim()
              ? { defaultBranch: values.defaultBranch.trim() }
              : {}),
          },
        });
        props.onOpenChange(false);
        props.onCreated(created);
      },
    },
    [repoApi, props.projectId, props.onOpenChange, props.onCreated],
  );

  const form = useForm(
    {
      schema: gitRepositoryCreateSchema,
      initialValues: {
        slug: props.defaultSlug ?? "",
        defaultBranch: "main",
      },
      handler: async (values) => {
        await create.run(values);
      },
    },
    [props.open, props.defaultSlug],
  );

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="code-create-dialog">
        <DialogHeader>
          <DialogTitle>{tr("code.repos.create.title")}</DialogTitle>
        </DialogHeader>
        <form
          {...form.props}
          className="flex flex-col gap-4"
          data-testid="code-create-form"
        >
          <Control
            input={form.input.slug}
            label={tr("code.repos.create.slug")}
            description={tr("code.repos.create.slugDescription")}
            placeholder={
              props.projectSlug || tr("code.repos.create.slugPlaceholder")
            }
            disabled={create.loading}
            inputProps={{
              "data-testid": "code-create-slug",
              autoFocus: true,
            }}
          />
          <Control
            input={form.input.defaultBranch}
            label={tr("code.repos.create.defaultBranch")}
            placeholder="main"
            disabled={create.loading}
            inputProps={{ "data-testid": "code-create-default-branch" }}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={create.loading}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("code.repos.create.cancel")}
            </Button>
            <Button
              type="submit"
              loading={create.loading}
              data-testid="code-create-submit"
            >
              {tr("code.repos.create.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default CodeRepositoryCreateDialog;
