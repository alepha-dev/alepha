import type { CapabilityKey } from "../../../../api/schemas/capabilityKeySchema.ts";
import type {
  CapabilityDescriptor,
  CapabilityOptionDescriptor,
} from "../../../../api/schemas/CapabilityRegistry.ts";
import { CAPABILITY_ICONS } from "./ProjectCreate.tsx";
import ProjectCreateModuleToggle from "./ProjectCreateModuleToggle.tsx";

export interface ProjectCreateStepSetupProps {
  title: string;
  helper: string;
  sections: Array<{
    key: CapabilityKey;
    capability: CapabilityDescriptor;
    options: CapabilityOptionDescriptor[];
  }>;
  values: Record<string, Record<string, boolean>>;
  onToggle: (key: CapabilityKey, option: string) => void;
  soonLabel: string;
  tr: (key: never) => string;
}

/**
 * "Set it up" - one section per enabled capability that has something to ask.
 *
 * ⚠️ A capability with no wizard options contributes nothing, which is what
 * lets a Remember-only project skip this step entirely rather than see an
 * empty screen. That is also what makes the step count variable, and the
 * button below carries a React 19 hazard because of it.
 */
const ProjectCreateStepSetup = (props: ProjectCreateStepSetupProps) => {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight">{props.title}</h1>
        <p className="text-muted-foreground text-sm">{props.helper}</p>
      </div>
      {props.sections.map((section) => (
        <div key={section.key} className="flex flex-col gap-2">
          <span className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
            {props.tr(section.capability.labelKey as never)}
          </span>
          {section.options.map((option) => (
            <ProjectCreateModuleToggle
              key={option.key}
              icon={CAPABILITY_ICONS[section.key]}
              label={props.tr(option.labelKey as never)}
              helper={props.tr(option.descriptionKey as never)}
              checked={props.values[section.key]?.[option.key] === true}
              onChange={() => props.onToggle(section.key, option.key)}
              // Rendered disabled rather than hidden: the wizard is where
              // someone decides what Lore is for, and hiding Deploy means the
              // reader who deploys elsewhere never learns Lore will do it.
              disabled={option.soon}
              badge={option.soon ? props.soonLabel : undefined}
            />
          ))}
        </div>
      ))}
    </div>
  );
};

export default ProjectCreateStepSetup;
