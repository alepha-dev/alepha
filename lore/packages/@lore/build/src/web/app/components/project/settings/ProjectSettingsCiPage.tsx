import { CiDefaultMachineCard } from "./CiDefaultMachineCard.tsx";
import { CiSecretsCard } from "./CiSecretsCard.tsx";

/**
 * Project Settings > Pipelines > Options (#E231, #Q5506, #Q5508): hosts the CI
 * default machine picker and the project-level encrypted CI secrets card.
 */
const ProjectSettingsCiPage = () => (
  <div className="flex flex-col gap-6">
    <CiDefaultMachineCard />
    <CiSecretsCard />
  </div>
);

export default ProjectSettingsCiPage;
