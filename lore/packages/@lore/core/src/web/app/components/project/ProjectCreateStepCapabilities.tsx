import type { CapabilityKey } from "../../../../api/schemas/capabilityKeySchema.ts";
import type { CapabilityDescriptor } from "../../../../api/schemas/CapabilityRegistry.ts";
import ProjectCreatePillarToggle, {
  type ProjectCreatePillarToggleProps,
} from "./ProjectCreatePillarToggle.tsx";

export interface ProjectCreateStepCapabilitiesProps {
  title: string;
  helper: string;
  capabilities: CapabilityDescriptor[];
  enabled: CapabilityKey[];
  onToggle: (key: CapabilityKey) => void;
  tr: (key: never) => string;
}

/**
 * "What is this project?" - the question the old step 3 never asked.
 *
 * It offered Folios, Kanban and Releases: one product, one *view* of quests,
 * and one *grouping* of quests, with nothing on screen saying what Lore is
 * for. These are the surfaces, and the reader picks the ones they came
 * for. The pillars only (#Q6651): the general capabilities are on or off
 * without being asked, and Settings > General > Capabilities switches them.
 */
const ProjectCreateStepCapabilities = (
  props: ProjectCreateStepCapabilitiesProps,
) => {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight">{props.title}</h1>
        <p className="text-muted-foreground text-sm">{props.helper}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {props.capabilities.map((capability) => (
          <ProjectCreatePillarToggle
            key={capability.key}
            picture={
              capability.key as ProjectCreatePillarToggleProps["picture"]
            }
            label={props.tr(capability.labelKey as never)}
            helper={props.tr(capability.descriptionKey as never)}
            checked={props.enabled.includes(capability.key)}
            onChange={() => props.onToggle(capability.key)}
          />
        ))}
      </div>
    </div>
  );
};

export default ProjectCreateStepCapabilities;
