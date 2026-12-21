import { OrganizationMembers } from "@alepha/ui/organizations";
import { useStore } from "alepha/react";
import { useRouter } from "alepha/react/router";

import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { useRank } from "../../shared/useRank.ts";

const ProjectSettingsMembersPage = () => {
  const [project] = useStore(currentProjectAtom);
  const { can } = useRank();
  const router = useRouter();

  if (!project) return null;

  return (
    <div className="-m-4 flex min-h-0 flex-1 flex-col md:-m-6">
      <OrganizationMembers
        organizationId={project.organizationId}
        can={can}
        flat
        onLeft={() => router.push("home")}
      />
    </div>
  );
};

export default ProjectSettingsMembersPage;
