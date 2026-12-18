import {
  type CapabilityKey,
  GENERAL_CAPABILITY_KEYS,
} from "../../../../api/schemas/capabilityKeySchema.ts";
import type { CapabilityDescriptor } from "../../../../api/schemas/CapabilityRegistry.ts";
import { CAPABILITY_ICONS } from "./ProjectCreate.tsx";
import ProjectCreateModuleToggle from "./ProjectCreateModuleToggle.tsx";

export interface ProjectCreateStepCapabilitiesProps {
  title: string;
  helper: string;
  capabilities: CapabilityDescriptor[];
  enabled: CapabilityKey[];
  onToggle: (key: CapabilityKey) => void;
  generalLabel: string;
  pillarsLabel: string;
  tr: (key: never) => string;
}

/**
 * "What is this project?" - the question the old step 3 never asked.
 *
 * It offered Folios, Kanban and Releases: one product, one *view* of quests,
 * and one *grouping* of quests, with nothing on screen saying what Lore is
 * for. These are the surfaces, and the reader picks the ones they came
 * for: General first (Activity, Chat, Reports), then the pillars, the same
 * layout as Settings > General > Capabilities (#Q4007).
 */
const ProjectCreateStepCapabilities = (
  props: ProjectCreateStepCapabilitiesProps,
) => {
  const general = GENERAL_CAPABILITY_KEYS.map((key) =>
    props.capabilities.find((it) => it.key === key),
  ).filter((it) => it !== undefined);
  const groups = [
    { key: "general", label: props.generalLabel, items: general },
    {
      key: "pillars",
      label: props.pillarsLabel,
      items: props.capabilities.filter((it) => it.group === "pillar"),
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight">{props.title}</h1>
        <p className="text-muted-foreground text-sm">{props.helper}</p>
      </div>
      {groups.map((group) => (
        <div
          key={group.key}
          className="flex flex-col gap-2"
          data-testid={`capability-group-${group.key}`}
        >
          <span className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
            {group.label}
          </span>
          {group.items.map((capability) => (
            <ProjectCreateModuleToggle
              key={capability.key}
              icon={CAPABILITY_ICONS[capability.key]}
              label={props.tr(capability.labelKey as never)}
              helper={props.tr(capability.descriptionKey as never)}
              checked={props.enabled.includes(capability.key)}
              onChange={() => props.onToggle(capability.key)}
            />
          ))}
        </div>
      ))}
    </div>
  );
};

export default ProjectCreateStepCapabilities;
