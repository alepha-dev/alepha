import type { ProjectCreateDialogProps } from "@lore/core/web";
import { useQueryClient } from "alepha/react";
import { useRouter } from "alepha/react/router";

import RequirementSheet from "./RequirementSheet.tsx";

/**
 * New requirement, from the header's "+" menu (registered by
 * `RequirementsShell`). Opens the requirement it made, as New use case and
 * New persona do.
 */
export type RequirementCreateMenuSheetProps = ProjectCreateDialogProps;

const RequirementCreateMenuSheet = (props: RequirementCreateMenuSheetProps) => {
  // A page of this package, named by string from a registry-driven menu.
  const router = useRouter<any>();
  const queries = useQueryClient();

  return (
    <RequirementSheet
      projectId={props.project.id}
      open={props.open}
      onOpenChange={props.onOpenChange}
      onSubmit={(requirement) => {
        props.onOpenChange(false);
        queries.invalidate(["requirements", props.project.id]);
        void router.push("projectRequirements", {
          params: { projectSlug: props.project.slug },
          query: { requirement: String(requirement.number) },
        });
      }}
    />
  );
};

export default RequirementCreateMenuSheet;
