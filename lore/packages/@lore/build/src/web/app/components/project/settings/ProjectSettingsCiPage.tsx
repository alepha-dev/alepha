import { CiSecretsCard } from "./CiSecretsCard.tsx";

/**
 * Project Settings > Pipelines > Options (#E231, #Q5506): the project-level
 * encrypted CI secrets card. The default CI machine picker went with #Q6753
 * (#E274): a pipeline follows each machine's New runs setting.
 */
const ProjectSettingsCiPage = () => (
  <div className="flex flex-col gap-6">
    <CiSecretsCard />
  </div>
);

export default ProjectSettingsCiPage;
