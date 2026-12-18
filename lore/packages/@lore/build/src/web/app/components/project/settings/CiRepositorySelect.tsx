import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useForm, useFormValues } from "alepha/react/form";

import type { GitRepository } from "../../../../../api/schemas/gitRepositorySchema.ts";

const repoFilterSchema = z.object({
  repo: z.string(),
});

export interface CiRepositorySelectProps {
  repositories: GitRepository[];
  value: string;
  onChange: (slug: string) => void;
}

/**
 * Compact repository picker for Settings > Pipelines when a project has more
 * than one Lore repository (#Q5634).
 */
export const CiRepositorySelect = (props: CiRepositorySelectProps) => {
  const form = useForm({
    schema: repoFilterSchema,
    initialValues: { repo: props.value },
    handler: () => {},
  });
  const values = useFormValues(form);
  const current = values.repo ?? props.value;
  if (current !== props.value) {
    queueMicrotask(() => props.onChange(current));
  }

  if (props.repositories.length <= 1) {
    return null;
  }

  return (
    <Control
      input={form.input.repo}
      label=""
      size="sm"
      triggerClassName="w-auto min-w-36"
      items={props.repositories.map((repo) => ({
        value: repo.slug,
        label: repo.slug,
      }))}
    />
  );
};
