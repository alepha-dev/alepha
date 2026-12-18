import { CiSecretsCard } from "./CiSecretsCard.tsx";

/**
 * Project Settings > General > CI (#E231, #Q5506): hosts the project-level
 * encrypted CI secrets card (and CI default machine picker in #Q5508).
 */
const ProjectSettingsCiPage = () => (
  <div className="flex flex-col gap-6">
    <CiSecretsCard />
  </div>
);

export default ProjectSettingsCiPage;
