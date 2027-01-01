import { cn } from "@alepha/ui";
import { Check } from "lucide-react";

import LorePicture, { type LorePictureProps } from "../shared/LorePicture.tsx";

export interface ProjectCreatePillarToggleProps {
  /**
   * The pillar's picture, the one Home shows for it.
   */
  picture: LorePictureProps["name"];
  label: string;
  helper: string;
  checked: boolean;
  onChange: () => void;
}

/**
 * One pillar to switch on or off in the new-project form: its picture from
 * Home, its name and what it holds. The picture is held back while the pillar
 * is off, so the four read at a glance as chosen or not.
 */
const ProjectCreatePillarToggle = (props: ProjectCreatePillarToggleProps) => {
  return (
    <button
      type="button"
      onClick={props.onChange}
      aria-pressed={props.checked}
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-lg border text-left transition-colors",
        props.checked
          ? "border-primary bg-primary/5 ring-primary/30 ring-1"
          : "border-border hover:border-border-hover hover:bg-hover",
      )}
    >
      <div
        aria-hidden
        className={cn(
          "h-24 w-full overflow-hidden transition-opacity duration-300 sm:h-28",
          props.checked ? "opacity-100" : "opacity-40 group-hover:opacity-70",
        )}
      >
        <LorePicture
          name={props.picture}
          className="h-[152%] w-full object-contain object-top"
        />
      </div>
      <span
        aria-hidden
        className={cn(
          "absolute top-3 right-3 flex size-5 items-center justify-center rounded-full border transition-colors",
          props.checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-border",
        )}
      >
        {props.checked && <Check className="size-3" />}
      </span>
      <span className="flex flex-col gap-0.5 p-4 pt-2">
        <span className="text-sm font-semibold">{props.label}</span>
        <span className="text-muted-foreground text-xs">{props.helper}</span>
      </span>
    </button>
  );
};

export default ProjectCreatePillarToggle;
